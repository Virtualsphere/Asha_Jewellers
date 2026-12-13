package com.asha.bridge;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import java.util.Properties;

/** Settings from bridge.properties (next to run.bat). Every key has a default. */
final class Config {

	final int port;
	final String bindHost;
	final List<String> allowedOrigins;
	final String serverUrl;
	final int usbPower;


	private Config(Properties p) {
		port = intOf(p, "bridge.port", 8765);
		bindHost = p.getProperty("bridge.bindHost", "127.0.0.1").trim();
		allowedOrigins = Arrays.stream(p.getProperty("bridge.allowedOrigins", "http://localhost:3000,http://127.0.0.1:3000").split(","))
				.map(String::trim).filter(s -> !s.isEmpty()).map(s -> s.replaceAll("/+$", "")).toList();
		serverUrl = p.getProperty("server.url", "http://localhost:3000").trim().replaceAll("/+$", "");
		usbPower = intOf(p, "usb.power", 5);
	}

	static File homeDir() {
		return new File(System.getProperty("bridge.home", System.getProperty("user.dir"))).getAbsoluteFile();
	}

	static Config load() {
		Properties p = new Properties();
		File file = new File(homeDir(), "bridge.properties");
		if (file.exists()) {
			try (InputStreamReader in = new InputStreamReader(new FileInputStream(file), StandardCharsets.UTF_8)) {
				p.load(in);
			} catch (IOException e) {
				System.err.println("Could not read " + file + ": " + e.getMessage() + " — using defaults");
			}
		} else {
			System.err.println("No bridge.properties in " + homeDir() + " — using defaults");
		}
		return new Config(p);
	}

	boolean originAllowed(String origin) {
		if (origin == null) {
			return true; // not a browser request (curl, the bridge's own tools)
		}
		String o = origin.trim().replaceAll("/+$", "");
		return allowedOrigins.contains("*") || allowedOrigins.contains(o);
	}

	private static int intOf(Properties p, String key, int fallback) {
		try {
			return Integer.parseInt(p.getProperty(key, String.valueOf(fallback)).trim());
		} catch (NumberFormatException e) {
			System.err.println("Setting " + key + " is not a number — using " + fallback);
			return fallback;
		}
	}
}
