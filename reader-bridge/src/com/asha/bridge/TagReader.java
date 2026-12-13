package com.asha.bridge;

import java.util.List;
import java.util.function.Consumer;

/**
 * One connected RFID reader, whatever its SDK (adapted from the Virtualsphere Inventory desktop app).
 * {@link UsbDeskReader}: UDR-105 desk reader over USB. {@link NetworkReader}: UHF reader on COM / IP
 * (the door reader). Calls block.
 */
public interface TagReader {

	/** One sighting of a tag during continuous reading. */
	record TagHit(String epc, int antenna, int rssi) {
	}

	String describe();

	boolean isConnected();

	void disconnect();

	/** Reads for {@code windowMs} and returns every distinct EPC seen (upper-case hex). */
	List<String> scanOnce(int windowMs);

	/** Starts reading until {@link #stopContinuous()}; batches of hits arrive on an SDK thread. */
	void startContinuous(Consumer<List<TagHit>> listener, Consumer<String> errorListener);

	void stopContinuous();

	boolean isReading();

	/** RF power (read range) of every antenna, in dBm. False if the reader refused. */
	default boolean setPower(int dbm) {
		return false;
	}

	/** Switches an output (buzzer / light) on for {@code durationMs}. Unsupported readers ignore it. */
	default void pulseOutput(int gpo, int durationMs) {
	}
}
