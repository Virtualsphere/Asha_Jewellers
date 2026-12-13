package com.asha.bridge;

import java.util.ArrayList;
import java.util.Hashtable;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

import org.hid4java.HidDevice;

import com.asha.bridge.usb.HidTransport;
import com.asha.bridge.usb.UsbReaders;
import com.gg.reader.api.dal.GClient;
import com.gg.reader.api.protocol.gx.EnumG;
import com.gg.reader.api.protocol.gx.LogBaseEpcInfo;
import com.gg.reader.api.protocol.gx.MsgAppSetGpo;
import com.gg.reader.api.protocol.gx.MsgBaseGetCapabilities;
import com.gg.reader.api.protocol.gx.MsgBaseInventoryEpc;
import com.gg.reader.api.protocol.gx.MsgBaseSetPower;
import com.gg.reader.api.protocol.gx.MsgBaseStop;
import com.gg.reader.api.protocol.gx.MsgBaseWriteEpc;
import com.gg.reader.api.protocol.gx.ParamEpcFilter;

/**
 * UDR-105 desk reader on USB, through the vendor's Java SDK (GClient) over USB-HID.
 * Adapted from the Virtualsphere Inventory desktop app; {@link #writeEpc} is new (Free Tag),
 * following the UDR-105 app's Write EPC.
 */
public final class UsbDeskReader implements TagReader {

	private static final int TIMEOUT_MS = 3000;
	private static final ScheduledExecutorService OUTPUTS = Executors.newSingleThreadScheduledExecutor(r -> {
		Thread t = new Thread(r, "udr105-gpo");
		t.setDaemon(true);
		return t;
	});

	private final GClient client = new GClient();
	private final HidTransport transport = new HidTransport();
	private final Object commandLock = new Object();
	private final String name;

	private volatile boolean connected;
	private volatile boolean reading;
	private volatile long antennaMask = 1;
	private volatile Consumer<LogBaseEpcInfo> tagSink;
	private volatile Consumer<String> errorSink;

	private UsbDeskReader(String name) {
		this.name = name;
		client.onTagEpcLog = (n, info) -> {
			Consumer<LogBaseEpcInfo> sink = tagSink;
			if (sink != null && info != null && info.getResult() == 0 && info.getEpc() != null) {
				sink.accept(info);
			}
		};
		client.onDisconnected = n -> {
			boolean was = connected;
			connected = false;
			reading = false;
			Consumer<String> sink = errorSink;
			if (was && sink != null) {
				sink.accept("USB reader disconnected (unplugged?)");
			}
		};
	}

	/** Every UDR-105 currently attached to USB (empty if none). */
	public static List<UsbReaders.Device> attached() {
		return UsbReaders.find(UsbReaders.DEFAULT_VENDOR_ID, UsbReaders.DEFAULT_PRODUCT_ID);
	}

	/** Opens the first attached UDR-105. */
	public static UsbDeskReader open() {
		List<UsbReaders.Device> found = attached();
		if (found.isEmpty()) {
			throw new IllegalStateException("No UDR-105 reader found on USB. Plug it in, wait a few seconds and try again.");
		}
		UsbReaders.Device target = found.get(0);
		HidDevice hid = UsbReaders.resolve(target);
		if (hid == null) {
			throw new IllegalStateException("The USB reader is no longer attached — was it unplugged?");
		}
		UsbDeskReader reader = new UsbDeskReader(target.product() == null || target.product().isBlank()
				? "UDR-105 USB" : target.product().trim() + " (USB)");
		if (!reader.transport.openDevice(hid)) {
			String reason = hid.getLastErrorMessage();
			throw new IllegalStateException("Could not open the USB reader" + (reason == null || reason.isBlank() ? "" : ": " + reason)
					+ ". Close any other program using it (the UDR-105 app or the vendor demo).");
		}
		if (!reader.client.open(target.address(), reader.transport, TIMEOUT_MS)) {
			reader.transport.close();
			throw new IllegalStateException("The reader SDK could not attach to the USB device.");
		}
		MsgBaseStop stop = new MsgBaseStop();
		reader.client.sendSynMsg(stop, 2000);
		if (stop.getRtCode() == -1) {
			reader.client.close();
			reader.transport.close();
			throw new IllegalStateException("The USB device opened but the reader did not answer. If it is in USB keyboard"
					+ " mode, switch it back to HID mode with the UDR-105 app first.");
		}
		reader.connected = true;
		MsgBaseGetCapabilities caps = new MsgBaseGetCapabilities();
		reader.client.sendSynMsg(caps, TIMEOUT_MS);
		if (caps.getRtCode() == 0 && caps.getAntennaCount() > 0) {
			int count = Math.min(32, caps.getAntennaCount());
			reader.antennaMask = count >= 32 ? 0xFFFFFFFFL : (1L << count) - 1;
		}
		return reader;
	}

	@Override
	public String describe() {
		return name;
	}

	/**
	 * Free Tag: rewrites the EPC of the tag that currently has {@code oldEpc}. A tag filter on the
	 * old EPC (EPC bank, from bit 32 — after CRC and PC) makes sure no other tag in range is written.
	 * The PC word is rewritten with the new EPC length, as the UDR-105 app does.
	 */
	public void writeEpc(String oldEpc, String newEpc, String accessPassword) {
		requireConnected();
		if (reading) {
			throw new IllegalStateException("The reader is busy with continuous reading.");
		}
		String oldHex = hex(oldEpc), newHex = hex(newEpc);
		if (oldHex.isEmpty() || newHex.isEmpty() || newHex.length() % 4 != 0) {
			throw new IllegalArgumentException("EPCs must be hex; the new EPC must be a multiple of 4 hex characters.");
		}
		String pc = String.format("%04X", ((newHex.length() / 4) << 11) & 0xFFFF);
		ParamEpcFilter filter = new ParamEpcFilter();
		filter.setArea(EnumG.ParamFilterArea_EPC);
		filter.setBitStart(32);
		filter.setHexData(oldHex);
		filter.setBitLength(oldHex.length() * 4);

		MsgBaseWriteEpc msg = new MsgBaseWriteEpc();
		msg.setAntennaEnable(antennaMask);
		msg.setArea(EnumG.WriteArea_Epc);
		msg.setStart(1); // word 0 is the CRC
		msg.setHexWriteData(pc + newHex);
		msg.setFilter(filter);
		if (accessPassword != null && !accessPassword.isBlank()) {
			msg.setHexPassword(accessPassword.trim());
		}
		synchronized (commandLock) {
			client.sendSynMsg(msg, TIMEOUT_MS);
		}
		int code = msg.getRtCode();
		if (code != 0) {
			String text = msg.getRtMsg();
			throw new IllegalStateException(code == -1 ? "No response from the reader (timeout)"
					: "The reader could not write the tag: " + (text == null || text.isBlank() ? "error code " + (code & 0xFF) : text)
							+ ". Keep the tag still on the reader and try again; a locked tag needs its access password.");
		}
	}

	private static String hex(String s) {
		String h = s == null ? "" : s.replaceAll("[\\s:-]", "").toUpperCase();
		if (!h.matches("[0-9A-F]*")) {
			throw new IllegalArgumentException("Not a hex EPC: " + s);
		}
		return h;
	}

	/** Pulses GPO output 1–4 (the UDR-105 has no higher outputs). */
	@Override
	public void pulseOutput(int gpo, int durationMs) {
		if (!connected || gpo < 1 || gpo > 4) {
			return;
		}
		OUTPUTS.execute(() -> setGpo(gpo, 1));
		OUTPUTS.schedule(() -> setGpo(gpo, 0), Math.max(100, durationMs), TimeUnit.MILLISECONDS);
	}

	private void setGpo(int gpo, int level) {
		if (!connected) {
			return;
		}
		MsgAppSetGpo msg = new MsgAppSetGpo();
		switch (gpo) {
			case 1 -> msg.setGpo1(level);
			case 2 -> msg.setGpo2(level);
			case 3 -> msg.setGpo3(level);
			default -> msg.setGpo4(level);
		}
		try {
			synchronized (commandLock) {
				client.sendSynMsg(msg, TIMEOUT_MS);
			}
		} catch (RuntimeException ignored) {
			// output not wired / reader busy
		}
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
			client.close();
		} catch (RuntimeException ignored) {
			// transport already gone
		}
		transport.close();
	}

	@Override
	public List<String> scanOnce(int windowMs) {
		requireConnected();
		if (reading) {
			throw new IllegalStateException("The reader is busy with continuous reading.");
		}
		Set<String> epcs = new LinkedHashSet<>();
		tagSink = info -> {
			synchronized (epcs) {
				epcs.add(info.getEpc().toUpperCase());
			}
		};
		try {
			if (!startInventory()) {
				throw new IllegalStateException("The reader refused the inventory command.");
			}
			Thread.sleep(windowMs);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		} finally {
			stopInventory();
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
		tagSink = info -> listener.accept(List.of(new TagHit(info.getEpc().toUpperCase(), info.getAntId(), info.getRssi())));
		reading = true;
		if (!startInventory()) {
			reading = false;
			tagSink = null;
			throw new IllegalStateException("The reader refused the inventory command.");
		}
	}

	@Override
	public void stopContinuous() {
		stopInventory();
		reading = false;
		tagSink = null;
	}

	@Override
	public boolean isReading() {
		return reading;
	}

	/** Lower power = shorter range, so only the tag held on the reader is read. */
	@Override
	public boolean setPower(int dbm) {
		requireConnected();
		MsgBaseSetPower msg = new MsgBaseSetPower();
		Hashtable<Integer, Integer> power = new Hashtable<>();
		for (int ant = 1; ant <= Math.max(1, Long.bitCount(antennaMask)); ant++) {
			power.put(ant, dbm);
		}
		msg.setDicPower(power);
		synchronized (commandLock) {
			client.sendSynMsg(msg, TIMEOUT_MS);
		}
		return msg.getRtCode() == 0;
	}

	private boolean startInventory() {
		MsgBaseInventoryEpc msg = new MsgBaseInventoryEpc();
		msg.setAntennaEnable(antennaMask);
		msg.setInventoryMode(EnumG.InventoryMode_Inventory);
		synchronized (commandLock) {
			client.sendSynMsg(msg, TIMEOUT_MS);
		}
		return msg.getRtCode() == 0;
	}

	private void stopInventory() {
		if (!connected) {
			return;
		}
		synchronized (commandLock) {
			client.sendSynMsg(new MsgBaseStop(), TIMEOUT_MS);
		}
	}

	private void requireConnected() {
		if (!connected) {
			throw new IllegalStateException("The USB reader is not connected.");
		}
	}
}
