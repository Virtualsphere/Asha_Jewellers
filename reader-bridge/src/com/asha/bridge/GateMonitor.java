package com.asha.bridge;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Door security gate, worked the same way as the Virtualsphere inventory app's Security Gate:
 * the website connects the door reader (IP address or COM port, reader in its normal / passive
 * mode), then starts monitoring. The reader reads continuously; every tag goes to the server
 * (/api/gate/&lt;door key&gt;/upload), and when the server answers "alarm": true (an item still in
 * stock is at the door) the reader's buzzer and light outputs are pulsed (SetGPO).
 *
 * <p>The last connection and alarm settings are saved in gate-state.properties. If monitoring was
 * on when the bridge stopped (PC restart), it reconnects and resumes by itself, and while
 * monitoring it reconnects every 5 s if the reader drops off the network / cable.
 */
final class GateMonitor {

	private static final int[] ANTENNA_CHOICES = { 1, 2, 4, 8, 16 };
	private static final long RESEND_MS = 2000;

	private final Config cfg;
	private final File stateFile = new File(Config.homeDir(), "gate-state.properties");
	private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
	private final Set<String> pending = ConcurrentHashMap.newKeySet();
	private final Map<String, Long> lastSent = new ConcurrentHashMap<>();
	private final ScheduledExecutorService exec = Executors.newScheduledThreadPool(2, r -> {
		Thread t = new Thread(r, "gate");
		t.setDaemon(true);
		return t;
	});

	// connection settings
	private volatile String address = "";
	private volatile int antennas = 1;
	private volatile int power = 30;
	// door (from the website's door list)
	private volatile String doorKey = "";
	private volatile String doorName = "";
	// alarm settings
	private volatile boolean buzzerOn = true;
	private volatile int buzzerGpo = 5;
	private volatile boolean lightOn = true;
	private volatile int lightGpo = 4;
	private volatile int pulseMs = 700;

	private volatile NetworkReader reader;
	/** The website asked to be connected (kept connected / reconnected until Disconnect). */
	private volatile boolean wantConnected;
	private volatile boolean monitoring;

	private volatile long reads, checked, alerts, sold, unknown;
	private volatile String lastError = "";
	private volatile String lastAlarm = "";
	private volatile String startedAt = "";

	GateMonitor(Config cfg) {
		this.cfg = cfg;
		load();
		exec.scheduleWithFixedDelay(this::watchdog, 5, 5, TimeUnit.SECONDS);
		exec.scheduleWithFixedDelay(this::flush, 300, 300, TimeUnit.MILLISECONDS);
	}

	/** At bridge start-up: resume monitoring if it was on when the bridge last stopped. */
	void resumeSaved() {
		if (monitoring && !address.isEmpty() && !doorKey.isEmpty()) {
			wantConnected = true;
			startedAt = now();
			log("Resuming door monitoring on " + address + " (" + doorName + ") — it was on when the bridge last stopped");
			exec.execute(this::watchdog);
		} else {
			monitoring = false;
		}
	}

	// ---------- website actions ----------

	List<String> ports() {
		return SerialPorts.detect();
	}

	synchronized Map<String, Object> connect(Map<String, Object> body) {
		String addr = str(body.get("address"));
		if (addr.isEmpty()) {
			throw new IllegalArgumentException("Enter the door reader's IP address or COM port.");
		}
		if (NetworkReader.isSerial(addr)) {
			addr = addr.toUpperCase();
		}
		int ant = intOf(body.get("antennas"), 1);
		boolean okAnt = false;
		for (int a : ANTENNA_CHOICES) {
			okAnt |= a == ant;
		}
		if (!okAnt) {
			throw new IllegalArgumentException("Antenna ports must be 1, 2, 4, 8 or 16.");
		}
		int pw = clamp(intOf(body.get("power"), 30), 5, 33);
		dropReader();
		monitoring = false;
		address = addr;
		antennas = ant;
		power = pw;
		wantConnected = false;
		save();
		openReader(); // throws with the SDK's message if it cannot connect
		wantConnected = true;
		save();
		return status();
	}

	synchronized Map<String, Object> disconnect() {
		monitoring = false;
		wantConnected = false;
		dropReader();
		pending.clear();
		lastError = "";
		save();
		log("Door reader disconnected");
		return status();
	}

	synchronized Map<String, Object> start(Map<String, Object> body) {
		applyAlarmSettings(body);
		String key = str(body.get("door_key"));
		if (!key.matches("[A-Za-z0-9]{8,64}")) {
			throw new IllegalArgumentException("Choose the door first.");
		}
		NetworkReader r = reader;
		if (r == null || !r.isConnected()) {
			throw new IllegalStateException("Connect the door reader first.");
		}
		doorKey = key;
		doorName = str(body.get("door_name"));
		lastSent.clear();
		pending.clear();
		reads = checked = alerts = sold = unknown = 0;
		lastAlarm = "";
		lastError = "";
		if (!r.isReading()) {
			startReading(r);
		}
		monitoring = true;
		startedAt = now();
		save();
		log("Door monitoring started on " + address + " (" + doorName + ")");
		return status();
	}

	synchronized Map<String, Object> stop() {
		monitoring = false;
		NetworkReader r = reader;
		if (r != null && r.isReading()) {
			try {
				r.stopContinuous();
			} catch (RuntimeException e) {
				log("Stop reading: " + e.getMessage());
			}
		}
		pending.clear();
		save();
		log("Door monitoring stopped");
		return status();
	}

	synchronized Map<String, Object> settings(Map<String, Object> body) {
		applyAlarmSettings(body);
		save();
		return status();
	}

	Map<String, Object> testAlarm(Map<String, Object> body) {
		synchronized (this) {
			applyAlarmSettings(body);
			save();
		}
		NetworkReader r = reader;
		if (r == null || !r.isConnected()) {
			throw new IllegalStateException("Connect the door reader first.");
		}
		if (!buzzerOn && !lightOn) {
			throw new IllegalArgumentException("Both the buzzer and the light are switched off.");
		}
		pulse(r);
		return Map.of("ok", true, "pulsed", outputsText());
	}

	/** Bridge shutting down: release the reader but keep the saved "monitoring" flag so it resumes. */
	void shutdown() {
		exec.shutdownNow();
		NetworkReader r = reader;
		reader = null;
		if (r != null) {
			try {
				r.disconnect();
			} catch (RuntimeException ignored) {
				// closing anyway
			}
		}
	}

	Map<String, Object> status() {
		NetworkReader r = reader;
		Map<String, Object> m = new LinkedHashMap<>();
		m.put("address", address);
		m.put("antennas", antennas);
		m.put("power", power);
		m.put("door_key", doorKey);
		m.put("door_name", doorName);
		m.put("connected", r != null && r.isConnected());
		m.put("reconnecting", wantConnected && (r == null || !r.isConnected()));
		m.put("monitoring", monitoring);
		m.put("reading", r != null && r.isReading());
		m.put("started_at", startedAt);
		m.put("buzzer_on", buzzerOn);
		m.put("buzzer_gpo", buzzerGpo);
		m.put("light_on", lightOn);
		m.put("light_gpo", lightGpo);
		m.put("pulse_ms", pulseMs);
		m.put("reads", reads);
		m.put("checked", checked);
		m.put("alerts", alerts);
		m.put("sold", sold);
		m.put("unknown", unknown);
		m.put("last_alarm", lastAlarm);
		m.put("last_error", lastError);
		return m;
	}

	// ---------- reader ----------

	private void openReader() {
		log("Connecting to door reader " + address + " (" + antennas + " antenna port(s), " + power + " dBm)");
		NetworkReader opened;
		try {
			opened = NetworkReader.open(address, antennas);
		} catch (UnsatisfiedLinkError e) {
			throw new IllegalStateException("Reader driver (ModuleAPIJni.dll) could not be loaded: " + e.getMessage());
		}
		try {
			opened.setPower(power);
		} catch (RuntimeException e) {
			log("Could not set power, keeping the reader's own: " + e.getMessage());
		}
		reader = opened;
		lastError = "";
		log("Door reader connected: " + opened.describe());
	}

	private void startReading(NetworkReader r) {
		r.startContinuous(hits -> {
			reads += hits.size();
			if (monitoring) {
				hits.forEach(h -> pending.add(h.epc()));
			}
		}, err -> {
			lastError = err;
			log(err + (monitoring ? " — restarting in 5 s" : ""));
		});
	}

	private void dropReader() {
		NetworkReader r = reader;
		reader = null;
		if (r != null) {
			try {
				r.disconnect();
			} catch (RuntimeException ignored) {
				// already gone
			}
		}
	}

	/** Every 5 s: reconnect a dropped reader, restart reading that stopped on an error. */
	private synchronized void watchdog() {
		if (!wantConnected) {
			return;
		}
		try {
			NetworkReader r = reader;
			if (r == null || !r.isConnected()) {
				dropReader();
				openReader();
				r = reader;
			}
			if (monitoring && !r.isReading()) {
				startReading(r);
				log("Door monitoring running on " + address);
			}
		} catch (RuntimeException e) {
			lastError = "Door reader not reachable: " + e.getMessage() + " (retrying every 5 s)";
			log(lastError);
			if (monitoring) {
				dropReader();
			}
		}
	}

	// ---------- server check + alarm ----------

	private void flush() {
		if (!monitoring || pending.isEmpty() || doorKey.isEmpty()) {
			return;
		}
		long nowMs = System.currentTimeMillis();
		List<String> batch = new ArrayList<>();
		for (String epc : List.copyOf(pending)) {
			pending.remove(epc);
			Long last = lastSent.get(epc);
			if (last == null || nowMs - last >= RESEND_MS) {
				batch.add(epc);
				lastSent.put(epc, nowMs);
			}
		}
		lastSent.values().removeIf(t -> nowMs - t > 60_000);
		if (batch.isEmpty()) {
			return;
		}
		try {
			HttpRequest request = HttpRequest.newBuilder(URI.create(cfg.serverUrl + "/api/gate/" + doorKey + "/upload"))
					.timeout(Duration.ofSeconds(4)).header("Content-Type", "application/json")
					.POST(HttpRequest.BodyPublishers.ofString(Json.write(Map.of("epcs", batch)))).build();
			HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
			if (response.statusCode() != 200) {
				String msg = response.body();
				try {
					if (Json.parse(msg) instanceof Map<?, ?> err && err.get("error") != null) {
						msg = String.valueOf(err.get("error"));
					}
				} catch (RuntimeException ignored) {
					// not JSON
				}
				lastError = "Server refused the door check: " + truncate(msg, 200);
				log(lastError);
				return;
			}
			if (lastError.startsWith("Server")) {
				lastError = "";
			}
			Object parsed = Json.parse(response.body());
			if (!(parsed instanceof Map<?, ?> reply)) {
				return;
			}
			List<String> alertCodes = new ArrayList<>();
			if (reply.get("results") instanceof List<?> list) {
				for (Object o : list) {
					if (o instanceof Map<?, ?> res && !Boolean.TRUE.equals(res.get("repeat"))) {
						checked++;
						switch (String.valueOf(res.get("result"))) {
							case "ALERT" -> {
								alerts++;
								alertCodes.add(res.get("item_code") + " (" + res.get("epc") + ")");
							}
							case "SOLD" -> sold++;
							default -> unknown++;
						}
					}
				}
			}
			if (Boolean.TRUE.equals(reply.get("alarm"))) {
				lastAlarm = now() + "  " + (alertCodes.isEmpty() ? "item in stock" : String.join(", ", alertCodes));
				log("ALARM: " + lastAlarm);
				NetworkReader r = reader;
				if (r != null && r.isConnected()) {
					pulse(r);
				}
			}
		} catch (Exception e) {
			lastError = "Asha server not reachable at " + cfg.serverUrl + ": " + e.getMessage();
			log(lastError);
			pending.addAll(batch); // try these tags again
			batch.forEach(lastSent::remove);
		}
	}

	private void pulse(NetworkReader r) {
		if (buzzerOn && buzzerGpo > 0) {
			r.pulseOutput(buzzerGpo, pulseMs);
		}
		if (lightOn && lightGpo > 0 && !(buzzerOn && lightGpo == buzzerGpo)) {
			r.pulseOutput(lightGpo, pulseMs);
		}
	}

	private String outputsText() {
		List<String> parts = new ArrayList<>();
		if (buzzerOn) {
			parts.add("buzzer (output " + buzzerGpo + ")");
		}
		if (lightOn) {
			parts.add("light (output " + lightGpo + ")");
		}
		return String.join(" and ", parts);
	}

	private void applyAlarmSettings(Map<String, Object> body) {
		if (body.containsKey("buzzer_on")) {
			buzzerOn = Boolean.TRUE.equals(body.get("buzzer_on"));
		}
		if (body.containsKey("buzzer_gpo")) {
			buzzerGpo = clamp(intOf(body.get("buzzer_gpo"), 5), 1, 8);
		}
		if (body.containsKey("light_on")) {
			lightOn = Boolean.TRUE.equals(body.get("light_on"));
		}
		if (body.containsKey("light_gpo")) {
			lightGpo = clamp(intOf(body.get("light_gpo"), 4), 1, 8);
		}
		if (body.containsKey("pulse_ms")) {
			pulseMs = clamp(intOf(body.get("pulse_ms"), 700), 100, 10_000);
		}
	}

	// ---------- saved state ----------

	private void load() {
		if (!stateFile.exists()) {
			return;
		}
		Properties p = new Properties();
		try (InputStreamReader in = new InputStreamReader(new FileInputStream(stateFile), StandardCharsets.UTF_8)) {
			p.load(in);
		} catch (IOException e) {
			log("Could not read " + stateFile + ": " + e.getMessage());
			return;
		}
		address = p.getProperty("address", "").trim();
		antennas = intOf(p.getProperty("antennas"), 1);
		power = intOf(p.getProperty("power"), 30);
		doorKey = p.getProperty("doorKey", "").trim();
		doorName = p.getProperty("doorName", "").trim();
		buzzerOn = !"false".equals(p.getProperty("buzzerOn"));
		buzzerGpo = clamp(intOf(p.getProperty("buzzerGpo"), 5), 1, 8);
		lightOn = !"false".equals(p.getProperty("lightOn"));
		lightGpo = clamp(intOf(p.getProperty("lightGpo"), 4), 1, 8);
		pulseMs = clamp(intOf(p.getProperty("pulseMs"), 700), 100, 10_000);
		monitoring = "true".equals(p.getProperty("monitoring"));
	}

	private void save() {
		Properties p = new Properties();
		p.setProperty("address", address);
		p.setProperty("antennas", String.valueOf(antennas));
		p.setProperty("power", String.valueOf(power));
		p.setProperty("doorKey", doorKey);
		p.setProperty("doorName", doorName);
		p.setProperty("buzzerOn", String.valueOf(buzzerOn));
		p.setProperty("buzzerGpo", String.valueOf(buzzerGpo));
		p.setProperty("lightOn", String.valueOf(lightOn));
		p.setProperty("lightGpo", String.valueOf(lightGpo));
		p.setProperty("pulseMs", String.valueOf(pulseMs));
		p.setProperty("monitoring", String.valueOf(monitoring));
		try (OutputStreamWriter out = new OutputStreamWriter(new FileOutputStream(stateFile), StandardCharsets.UTF_8)) {
			p.store(out, "Door gate settings - written by the Reader Bridge from the website's Security Gate tab");
		} catch (IOException e) {
			log("Could not save " + stateFile + ": " + e.getMessage());
		}
	}

	// ---------- small helpers ----------

	private static String str(Object v) {
		return v == null ? "" : String.valueOf(v).trim();
	}

	private static int intOf(Object v, int fallback) {
		if (v instanceof Number n) {
			return n.intValue();
		}
		try {
			return v == null ? fallback : Integer.parseInt(String.valueOf(v).trim());
		} catch (NumberFormatException e) {
			return fallback;
		}
	}

	private static int clamp(int v, int min, int max) {
		return Math.max(min, Math.min(max, v));
	}

	private static String truncate(String s, int max) {
		return s == null ? "" : s.length() > max ? s.substring(0, max) + "…" : s;
	}

	private static String now() {
		return LocalDateTime.now().withNano(0).toString().replace('T', ' ');
	}

	private static void log(String msg) {
		System.out.println(LocalDateTime.now().withNano(0) + " [gate] " + msg.replace("\u2014", "-").replace("\u2026", "..."));
	}
}
