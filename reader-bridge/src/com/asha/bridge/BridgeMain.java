package com.asha.bridge;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

/**
 * Asha Reader Bridge — a small local service on the shop PC that lets the website use the RFID
 * readers, which a browser cannot reach directly (vendor Java SDKs over USB-HID / COM / IP).
 *
 * <pre>
 * GET  /status                       bridge, USB reader and gate state
 * POST /usb/connect | /usb/disconnect
 * POST /usb/scan        {"ms":800}                         -> {"epcs":[...]}
 * POST /usb/write-epc   {"old_epc","new_epc","access_password"?} -> {"ok":true,"verified":true}
 * GET  /gate/ports                                        -> {"ports":["COM3",...]}
 * POST /gate/connect    {"address","antennas","power"}   door reader over IP / COM
 * POST /gate/disconnect
 * POST /gate/start      {"door_key","door_name", alarm settings} | /gate/stop
 * POST /gate/settings   {"buzzer_on","buzzer_gpo","light_on","light_gpo","pulse_ms"}
 * POST /gate/test-alarm
 * </pre>
 *
 * Listens on 127.0.0.1 only; browsers are let in only from bridge.allowedOrigins.
 */
public final class BridgeMain {

	static final String VERSION = "1.0.0";

	private final Config cfg;
	private final GateMonitor gate;
	private final Object usbLock = new Object();
	private volatile UsbDeskReader usb;

	private BridgeMain(Config cfg) {
		this.cfg = cfg;
		this.gate = new GateMonitor(cfg);
	}

	public static void main(String[] args) throws IOException {
		Config cfg = Config.load();
		BridgeMain bridge = new BridgeMain(cfg);
		HttpServer server = HttpServer.create(new InetSocketAddress(cfg.bindHost, cfg.port), 0);
		server.createContext("/", bridge::handle);
		server.setExecutor(Executors.newFixedThreadPool(4));
		server.start();
		log("Asha Reader Bridge " + VERSION + " listening on http://" + cfg.bindHost + ":" + cfg.port);
		log("Website origins allowed: " + cfg.allowedOrigins + " - server: " + cfg.serverUrl);
		bridge.gate.resumeSaved();
		Runtime.getRuntime().addShutdownHook(new Thread(() -> {
			bridge.gate.shutdown();
			UsbDeskReader r = bridge.usb;
			if (r != null) {
				r.disconnect();
			}
		}));
	}

	private void handle(HttpExchange ex) throws IOException {
		String origin = ex.getRequestHeaders().getFirst("Origin");
		try {
			if (!cfg.originAllowed(origin)) {
				send(ex, 403, Map.of("error", "This website (" + origin + ") is not in bridge.allowedOrigins"), null);
				return;
			}
			if ("OPTIONS".equals(ex.getRequestMethod())) {
				send(ex, 204, null, origin);
				return;
			}
			String path = ex.getRequestURI().getPath().replaceAll("/+$", "");
			String route = ex.getRequestMethod() + " " + (path.isEmpty() ? "/" : path);
			Map<String, Object> body = "POST".equals(ex.getRequestMethod()) ? readBody(ex) : Map.of();
			Object result = switch (route) {
				case "GET /", "GET /status" -> status();
				case "POST /usb/connect" -> usbConnect();
				case "POST /usb/disconnect" -> usbDisconnect();
				case "POST /usb/scan" -> usbScan(body);
				case "POST /usb/write-epc" -> usbWriteEpc(body);
				case "GET /gate/ports" -> Map.of("ports", gate.ports());
				case "GET /gate/status" -> gate.status();
				case "POST /gate/connect" -> gate.connect(body);
				case "POST /gate/disconnect" -> gate.disconnect();
				case "POST /gate/start" -> gate.start(body);
				case "POST /gate/stop" -> gate.stop();
				case "POST /gate/settings" -> gate.settings(body);
				case "POST /gate/test-alarm" -> gate.testAlarm(body);
				default -> throw new NotFound(route);
			};
			send(ex, 200, result, origin);
		} catch (NotFound e) {
			send(ex, 404, Map.of("error", "Unknown bridge route: " + e.getMessage()), origin);
		} catch (IllegalArgumentException e) {
			send(ex, 400, Map.of("error", e.getMessage()), origin);
		} catch (Conflict | IllegalStateException e) {
			send(ex, 409, Map.of("error", String.valueOf(e.getMessage())), origin);
		} catch (RuntimeException | UnsatisfiedLinkError e) {
			log("Error: " + e);
			send(ex, 500, Map.of("error", String.valueOf(e.getMessage())), origin);
		}
	}

	// ---------- USB desk reader ----------

	private UsbDeskReader usbReader() {
		UsbDeskReader r = usb;
		if (r != null && r.isConnected()) {
			return r;
		}
		r = UsbDeskReader.open();
		try {
			r.setPower(cfg.usbPower);
		} catch (RuntimeException ignored) {
			// keep the reader's own power
		}
		usb = r;
		log("USB reader connected: " + r.describe() + " at " + cfg.usbPower + " dBm");
		return r;
	}

	private Map<String, Object> usbConnect() {
		synchronized (usbLock) {
			return Map.of("connected", true, "name", usbReader().describe());
		}
	}

	private Map<String, Object> usbDisconnect() {
		synchronized (usbLock) {
			UsbDeskReader r = usb;
			usb = null;
			if (r != null) {
				r.disconnect();
			}
			return Map.of("connected", false);
		}
	}

	private Map<String, Object> usbScan(Map<String, Object> body) {
		int ms = clamp(intOf(body.get("ms"), 800), 200, 5000);
		synchronized (usbLock) {
			return Map.of("epcs", usbReader().scanOnce(ms));
		}
	}

	private Map<String, Object> usbWriteEpc(Map<String, Object> body) {
		String oldEpc = hex(body.get("old_epc")), newEpc = hex(body.get("new_epc"));
		if (oldEpc.isEmpty() || newEpc.isEmpty()) {
			throw new IllegalArgumentException("old_epc and new_epc are required");
		}
		String password = body.get("access_password") == null ? null : String.valueOf(body.get("access_password"));
		synchronized (usbLock) {
			UsbDeskReader r = usbReader();
			List<String> before = r.scanOnce(700);
			if (!before.contains(oldEpc)) {
				throw new Conflict("The tag " + oldEpc + " is not on the reader" + (before.isEmpty() ? " (no tag read)." : " (read: " + String.join(", ", before) + ").")
						+ " Place that tag on the reader and try again.");
			}
			r.writeEpc(oldEpc, newEpc, password);
			List<String> after = r.scanOnce(900);
			boolean verified = after.contains(newEpc);
			if (!verified && after.contains(oldEpc)) {
				throw new IllegalStateException("The reader reported success, but the tag still reads " + oldEpc + ". Try again.");
			}
			log("Free Tag: wrote " + newEpc + " over " + oldEpc + (verified ? " (verified)" : " (not read back)"));
			Map<String, Object> m = new LinkedHashMap<>();
			m.put("ok", true);
			m.put("verified", verified);
			m.put("read_after", after);
			return m;
		}
	}

	// ---------- status ----------

	private Map<String, Object> status() {
		Map<String, Object> usbState = new LinkedHashMap<>();
		UsbDeskReader r = usb;
		usbState.put("connected", r != null && r.isConnected());
		usbState.put("name", r == null ? null : r.describe());
		try {
			usbState.put("attached", UsbDeskReader.attached().size());
		} catch (RuntimeException | UnsatisfiedLinkError e) {
			usbState.put("attached", 0);
			usbState.put("error", e.getMessage());
		}
		usbState.put("power_dbm", cfg.usbPower);
		Map<String, Object> m = new LinkedHashMap<>();
		m.put("bridge", "Asha Reader Bridge");
		m.put("version", VERSION);
		m.put("server", cfg.serverUrl);
		m.put("usb", usbState);
		m.put("gate", gate.status());
		return m;
	}

	// ---------- HTTP plumbing ----------

	@SuppressWarnings("unchecked")
	private static Map<String, Object> readBody(HttpExchange ex) throws IOException {
		try (InputStream in = ex.getRequestBody()) {
			String text = new String(in.readNBytes(64 * 1024), StandardCharsets.UTF_8).trim();
			if (text.isEmpty()) {
				return Map.of();
			}
			Object parsed;
			try {
				parsed = Json.parse(text);
			} catch (RuntimeException e) {
				throw new IllegalArgumentException("Body is not valid JSON");
			}
			if (!(parsed instanceof Map<?, ?>)) {
				throw new IllegalArgumentException("Body must be a JSON object");
			}
			return (Map<String, Object>) parsed;
		}
	}

	private static void send(HttpExchange ex, int status, Object body, String origin) throws IOException {
		if (origin != null) {
			ex.getResponseHeaders().set("Access-Control-Allow-Origin", origin);
			ex.getResponseHeaders().set("Vary", "Origin");
			ex.getResponseHeaders().set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
			ex.getResponseHeaders().set("Access-Control-Allow-Headers", "Content-Type");
			// Chrome's Private Network Access: a LAN website calling this localhost service.
			ex.getResponseHeaders().set("Access-Control-Allow-Private-Network", "true");
		}
		if (body == null) {
			ex.sendResponseHeaders(status, -1);
			ex.close();
			return;
		}
		byte[] bytes = Json.write(body).getBytes(StandardCharsets.UTF_8);
		ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
		ex.sendResponseHeaders(status, bytes.length);
		try (OutputStream out = ex.getResponseBody()) {
			out.write(bytes);
		}
	}

	private static String hex(Object v) {
		String h = v == null ? "" : String.valueOf(v).replaceAll("[\\s:-]", "").toUpperCase();
		if (!h.matches("[0-9A-F]*")) {
			throw new IllegalArgumentException("Not a hex EPC: " + v);
		}
		return h;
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

	static void log(String msg) {
		System.out.println(LocalDateTime.now().withNano(0) + " " + msg);
	}

	private static final class NotFound extends RuntimeException {
		NotFound(String route) {
			super(route);
		}
	}

	private static final class Conflict extends RuntimeException {
		Conflict(String message) {
			super(message);
		}
	}
}
