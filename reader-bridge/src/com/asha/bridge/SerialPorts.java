package com.asha.bridge;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.List;

/** Lists the COM ports present on this PC (copied from the Virtualsphere inventory app). */
final class SerialPorts {

	private SerialPorts() {
	}

	/** Reads HKLM\HARDWARE\DEVICEMAP\SERIALCOMM to list connected COM ports — Windows-only, no extra library. */
	static List<String> detect() {
		List<String> ports = new ArrayList<>();
		try {
			Process process = new ProcessBuilder("reg", "query", "HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM")
					.redirectErrorStream(true)
					.start();
			try (BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream()))) {
				String line;
				while ((line = reader.readLine()) != null) {
					int idx = line.lastIndexOf("COM");
					if (idx >= 0) {
						String token = line.substring(idx).trim();
						if (token.matches("COM\\d+") && !ports.contains(token)) {
							ports.add(token);
						}
					}
				}
			}
			process.waitFor();
		} catch (Exception ignored) {
			// empty list: the website lets the user type the port
		}
		return ports;
	}
}
