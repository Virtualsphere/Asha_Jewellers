package com.asha.bridge;

import java.io.File;

/**
 * Native driver setup for the COM / IP reader SDK (same as the Virtualsphere desktop app).
 * ModuleAPI calls System.loadLibrary("ModuleAPIJni"), which only searches java.library.path —
 * run.bat passes -Djava.library.path=natives. ModuleAPIJni.dll needs PCOMM.DLL, which Windows
 * will not look for next to it, so that one is pre-loaded by absolute path.
 */
final class Natives {

	private static boolean preloaded;

	static File dir() {
		return new File(Config.homeDir(), "natives").getAbsoluteFile();
	}

	static synchronized void ensureModuleApi() {
		if (preloaded) {
			return;
		}
		preloaded = true;
		boolean is64Bit = System.getProperty("sun.arch.data.model", "64").contains("64");
		if (!is64Bit) {
			load(new File(dir(), "ACE.dll"));
		}
		load(new File(dir(), "PCOMM.DLL"));
	}

	static String missingMessage(UnsatisfiedLinkError e) {
		return "The COM/IP reader driver could not be loaded from " + dir() + " (" + e.getMessage()
				+ "). Start the bridge with run.bat so natives\\ is on java.library.path.";
	}

	private static void load(File dll) {
		if (dll.exists()) {
			try {
				System.load(dll.getAbsolutePath());
			} catch (UnsatisfiedLinkError e) {
				System.err.println("Could not pre-load " + dll + ": " + e.getMessage());
			}
		}
	}

	private Natives() {
	}
}
