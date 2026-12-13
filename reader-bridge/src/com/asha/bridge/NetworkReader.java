package com.asha.bridge;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

import com.uhf.api.cls.BackReadOption;
import com.uhf.api.cls.ErrInfo;
import com.uhf.api.cls.ReadExceptionListener;
import com.uhf.api.cls.ReadListener;
import com.uhf.api.cls.Reader;
import com.uhf.api.cls.Reader.Mtr_Param;
import com.uhf.api.cls.Reader.READER_ERR;
import com.uhf.api.cls.Reader.TAGINFO;

/**
 * UHF reader module reached by serial port ("COM3") or IP address ("192.168.1.100"), through
 * the vendor ModuleAPI SDK — the same SDK and connection steps as the RFID Reader Manager app.
 * Used for the security gate and, optionally, at the inventory desk.
 */
public final class NetworkReader implements TagReader {

	private final Reader reader = new Reader();
	private final String address;
	private final ScheduledExecutorService outputs = Executors.newSingleThreadScheduledExecutor(r -> {
		Thread t = new Thread(r, "reader-gpo");
		t.setDaemon(true);
		return t;
	});

	private volatile boolean connected;
	private volatile boolean reading;
	private volatile int[] antennas = { 1 };
	private volatile Consumer<TAGINFO[]> tagSink;
	private volatile Consumer<String> errorSink;

	private final ReadListener readListener = (r, tags) -> {
		Consumer<TAGINFO[]> sink = tagSink;
		if (sink != null && tags != null && tags.length > 0) {
			sink.accept(tags);
		}
	};

	private final ReadExceptionListener exceptionListener = (r, err) -> {
		reading = false;
		Consumer<String> sink = errorSink;
		if (sink != null) {
			sink.accept("Reader error: " + err + detail(r));
		}
	};

	private NetworkReader(String address) {
		this.address = address;
	}

	/** True for "COM3"-style addresses, false for IP addresses / host names. */
	public static boolean isSerial(String address) {
		return address != null && address.trim().toUpperCase().matches("COM\\d+");
	}

	/** Connects to {@code address} with the given number of antenna ports (1, 2, 4, 8 or 16). */
	public static NetworkReader open(String address, int antennaCount) {
		String target = address == null ? "" : address.trim();
		if (target.isEmpty()) {
			throw new IllegalStateException("Enter the reader's IP address or COM port.");
		}
		Natives.ensureModuleApi();
		NetworkReader nr = new NetworkReader(isSerial(target) ? target.toUpperCase() : target);
		READER_ERR err;
		try {
			err = nr.reader.InitReader_Notype(nr.address, Math.max(1, antennaCount));
		} catch (UnsatisfiedLinkError e) {
			throw new IllegalStateException(Natives.missingMessage(e));
		}
		if (err != READER_ERR.MT_OK_ERR) {
			throw new IllegalStateException("Could not connect to " + nr.address + " (" + err + detail(nr.reader) + "). "
					+ (isSerial(nr.address) ? "Check the cable and the COM port in Device Manager."
							: "Check the IP address and that this PC is on the reader's network."));
		}
		nr.connected = true;
		nr.reader.addReadListener(nr.readListener);
		nr.reader.addReadExceptionListener(nr.exceptionListener);
		nr.applyMaxPower(Math.max(1, antennaCount));
		nr.antennas = nr.resolveAntennas();
		return nr;
	}

	@Override
	public String describe() {
		return address;
	}

	@Override
	public boolean isConnected() {
		return connected;
	}

	@Override
	public void disconnect() {
		if (!connected) {
			return;
		}
		if (reading) {
			stopContinuous();
		}
		connected = false;
		try {
			reader.CloseReader();
		} catch (RuntimeException ignored) {
			// already closed
		}
		outputs.shutdownNow();
	}

	@Override
	public List<String> scanOnce(int windowMs) {
		requireConnected();
		if (reading) {
			throw new IllegalStateException("This reader is busy with continuous reading (Security gate?).");
		}
		Set<String> epcs = new LinkedHashSet<>();
		tagSink = tags -> {
			synchronized (epcs) {
				for (TAGINFO tag : tags) {
					epcs.add(Reader.bytes_Hexstr(tag.EpcId).toUpperCase());
				}
			}
		};
		try {
			READER_ERR err = reader.StartReading(antennas, antennas.length, options());
			if (err != READER_ERR.MT_OK_ERR) {
				throw new IllegalStateException("The reader refused to start reading (" + err + detail(reader) + ").");
			}
			Thread.sleep(windowMs);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		} finally {
			reader.StopReading();
			tagSink = null;
		}
		synchronized (epcs) {
			return new ArrayList<>(epcs);
		}
	}

	@Override
	public void startContinuous(Consumer<List<TagHit>> listener, Consumer<String> errorListener) {
		requireConnected();
		errorSink = errorListener;
		tagSink = tags -> {
			List<TagHit> hits = new ArrayList<>(tags.length);
			for (TAGINFO tag : tags) {
				hits.add(new TagHit(Reader.bytes_Hexstr(tag.EpcId).toUpperCase(), tag.AntennaID, tag.RSSI));
			}
			listener.accept(hits);
		};
		READER_ERR err = reader.StartReading(antennas, antennas.length, options());
		if (err != READER_ERR.MT_OK_ERR) {
			tagSink = null;
			throw new IllegalStateException("The reader refused to start reading (" + err + detail(reader) + ").");
		}
		reading = true;
	}

	@Override
	public void stopContinuous() {
		if (connected) {
			reader.StopReading();
		}
		reading = false;
		tagSink = null;
	}

	@Override
	public boolean isReading() {
		return reading;
	}

	/** Power in dBm for every connected antenna (the SDK works in 1/100 dBm), capped at the reader's maximum. */
	@Override
	public boolean setPower(int dbm) {
		requireConnected();
		int[] max = new int[1];
		int centi = dbm * 100;
		if (reader.ParamGet(Mtr_Param.MTR_PARAM_RF_MAXPOWER, max) == READER_ERR.MT_OK_ERR && max[0] > 0) {
			centi = Math.min(centi, max[0]);
		}
		int[] ants = antennas;
		Reader.AntPowerConf conf = reader.new AntPowerConf();
		conf.antcnt = ants.length;
		for (int i = 0; i < ants.length; i++) {
			Reader.AntPower power = reader.new AntPower();
			power.antid = ants[i];
			power.readPower = (short) centi;
			power.writePower = (short) centi;
			conf.Powers[i] = power;
		}
		return reader.ParamSet(Mtr_Param.MTR_PARAM_RF_ANTPOWER, conf) == READER_ERR.MT_OK_ERR;
	}

	/** Sets GPO {@code gpo} high (buzzer / light on) and back low after {@code durationMs}. */
	@Override
	public void pulseOutput(int gpo, int durationMs) {
		if (!connected || outputs.isShutdown()) {
			return;
		}
		outputs.execute(() -> reader.SetGPO(gpo, 1));
		outputs.schedule(() -> {
			if (connected) {
				reader.SetGPO(gpo, 0);
			}
		}, Math.max(100, durationMs), TimeUnit.MILLISECONDS);
	}

	private static BackReadOption options() {
		BackReadOption options = new BackReadOption();
		options.IsFastRead = false;
		options.ReadDuration = 200;
		options.ReadInterval = 0;
		options.FastReadDutyRation = 0;
		options.TMFlags.IsAntennaID = true;
		options.TMFlags.IsRSSI = true;
		return options;
	}

	/** Same as the vendor demo: set every antenna to the reader's maximum power right after connecting. */
	private void applyMaxPower(int antennaCount) {
		int[] maxPower = new int[1];
		if (reader.ParamGet(Mtr_Param.MTR_PARAM_RF_MAXPOWER, maxPower) != READER_ERR.MT_OK_ERR || maxPower[0] <= 0) {
			return;
		}
		Reader.AntPowerConf conf = reader.new AntPowerConf();
		conf.antcnt = antennaCount;
		for (int i = 0; i < antennaCount; i++) {
			Reader.AntPower power = reader.new AntPower();
			power.antid = i + 1;
			power.readPower = (short) maxPower[0];
			power.writePower = (short) maxPower[0];
			conf.Powers[i] = power;
		}
		reader.ParamSet(Mtr_Param.MTR_PARAM_RF_ANTPOWER, conf);
	}

	/** The antennas actually plugged in (the demo's CheckConnAntAndHL); antenna 1 if the reader won't say. */
	private int[] resolveAntennas() {
		Reader.ConnAnts_ST connAnts = reader.new ConnAnts_ST();
		if (reader.ParamGet(Mtr_Param.MTR_PARAM_READER_CONN_ANTS, connAnts) == READER_ERR.MT_OK_ERR && connAnts.antcnt > 0) {
			int[] resolved = new int[connAnts.antcnt];
			System.arraycopy(connAnts.connectedants, 0, resolved, 0, connAnts.antcnt);
			return resolved;
		}
		return new int[] { 1 };
	}

	private static String detail(Reader r) {
		try {
			ErrInfo info = new ErrInfo();
			r.GetLastDetailError(info);
			return info.errstr == null || info.errstr.isBlank() ? "" : " - " + info.errstr.trim();
		} catch (RuntimeException e) {
			return "";
		}
	}

	private void requireConnected() {
		if (!connected) {
			throw new IllegalStateException("The reader at " + address + " is not connected.");
		}
	}
}
