package com.asha.bridge.usb;

import java.net.Socket;
import java.util.Arrays;

import org.hid4java.HidDevice;

import com.gg.reader.api.dal.communication.CommunicationInterface;
import com.gg.reader.api.protocol.gx.Message;

/**
 * USB-HID transport for the vendor's Java SDK (GClient). The Java SDK only ships serial
 * and TCP transports; its C/C# siblings add USB-HID, and this class reproduces what the
 * vendor's native GReader.dll does (disassembled from OpenUSBHID / its send and receive
 * routines):
 *
 * <ul>
 * <li>Write: each protocol frame (0x5A header ... CRC16) is copied after report ID 0 into a
 * zero-padded output report and sent with hid_write — no extra length prefix.</li>
 * <li>Read: input reports are read with hid_read_timeout and every byte is appended to the
 * SDK's receive ring buffer. The SDK's own parser thread (startProcess) resynchronises on
 * the 0x5A header and drops the zero padding, exactly as it does for a serial stream.</li>
 * </ul>
 *
 * GClient.open(name, transport, timeout) does not open the transport itself — it only wires
 * its handlers and checks {@link #isConnected()} — so {@link #openDevice(HidDevice)} must be
 * called first.
 */
public final class HidTransport extends CommunicationInterface {

	/** Data bytes per output report the vendor DLL writes (256-byte buffer incl. report ID). */
	private static final int PREFERRED_REPORT_LEN = 255;
	/** Fallback for firmware that exposes the more common 64-byte report. */
	private static final int FALLBACK_REPORT_LEN = 63;
	private static final int READ_TIMEOUT_MS = 50;

	private final Object writeLock = new Object();
	private volatile HidDevice device;
	private volatile Thread readerThread;
	private volatile int reportLen = PREFERRED_REPORT_LEN;

	/** Opens the HID device and starts the receive and SDK-parse threads. */
	public boolean openDevice(HidDevice hidDevice) {
		if (hidDevice == null) {
			return false;
		}
		if (hidDevice.isClosed() && !hidDevice.open()) {
			return false;
		}
		this.device = hidDevice;
		keepRecived = true;
		Thread thread = new Thread(this::receiveLoop, "usb-hid-receive");
		thread.setDaemon(true);
		readerThread = thread;
		thread.start();
		startProcess();
		return true;
	}

	private void receiveLoop() {
		byte[] buffer = new byte[1024];
		while (keepRecived) {
			HidDevice current = device;
			if (current == null) {
				break;
			}
			int count;
			try {
				count = current.read(buffer, READ_TIMEOUT_MS);
			} catch (RuntimeException ex) {
				count = -1;
			}
			if (count < 0) {
				// Device unplugged or the handle closed underneath us.
				if (keepRecived) {
					keepRecived = false;
					wakeParser();
					triggerDisconnected();
				}
				break;
			}
			if (count == 0) {
				continue;
			}
			synchronized (lockRingBuffer) {
				try {
					ringBuffer.WriteBuffer(buffer, 0, count);
				} catch (Exception overflow) {
					// Ring buffer full: drop what's queued so the parser can resynchronise on the next frame.
					ringBuffer.Clear(ringBuffer.getDataCount());
				}
				lockRingBuffer.notifyAll();
			}
		}
	}

	private void wakeParser() {
		synchronized (lockRingBuffer) {
			lockRingBuffer.notifyAll();
		}
	}

	@Override
	public void send(byte[] frame) {
		HidDevice current = device;
		if (current == null || frame == null) {
			return;
		}
		synchronized (writeLock) {
			int offset = 0;
			while (offset < frame.length) {
				int len = reportLen;
				byte[] chunk = Arrays.copyOfRange(frame, offset, Math.min(frame.length, offset + len));
				int written = current.write(chunk, len, (byte) 0x00, true);
				if (written < 0 && len != FALLBACK_REPORT_LEN) {
					// Output report is shorter than the vendor's 255-byte default — retry with 64-byte reports.
					reportLen = FALLBACK_REPORT_LEN;
					continue;
				}
				offset += len;
			}
		}
	}

	@Override
	public void send(Message message) {
		try {
			if (isRs485) {
				message.msgType.mt_13 = "1";
				message.rs485Address = getRs485Address();
			}
			message.pack();
			send(message.toBytes(isRs485));
		} catch (Exception ignored) {
			// GClient.sendSynMsg reports a timeout to the caller if nothing comes back.
		}
	}

	@Override
	public void close() {
		keepRecived = false;
		wakeParser();
		HidDevice current = device;
		device = null;
		if (current != null) {
			try {
				current.close();
			} catch (RuntimeException ignored) {
				// already gone
			}
		}
		Thread thread = readerThread;
		if (thread != null && thread != Thread.currentThread()) {
			try {
				thread.join(500);
			} catch (InterruptedException ex) {
				Thread.currentThread().interrupt();
			}
		}
	}

	@Override
	public void dispose() {
		close();
	}

	@Override
	public boolean open(String name, int timeout) {
		return isConnected();
	}

	@Override
	public boolean open(Socket socket) {
		return false;
	}

	@Override
	public boolean open(String name, int baud, int timeout) {
		return isConnected();
	}

	@Override
	public boolean open(String name) {
		return isConnected();
	}

	@Override
	public int receive(byte[] buffer) {
		return 0;
	}

	@Override
	public boolean setBufferSize(int size) {
		return true;
	}
}
