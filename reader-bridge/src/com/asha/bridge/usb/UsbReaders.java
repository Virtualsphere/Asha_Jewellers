package com.asha.bridge.usb;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

import org.hid4java.HidDevice;
import org.hid4java.HidManager;
import org.hid4java.HidServices;
import org.hid4java.HidServicesSpecification;

/**
 * Discovers UDR-105 desktop readers on USB. The vendor's native SDK opens the reader with
 * hid_open(0x03EB, 0x2421) (read from GReader.dll's OpenUSBHID), so those are the defaults;
 * other firmware builds can be listed with all().
 */
public final class UsbReaders {

	public static final int DEFAULT_VENDOR_ID = 0x03EB;
	public static final int DEFAULT_PRODUCT_ID = 0x2421;

	/** One HID interface of an attached reader. */
	public record Device(String path, int vendorId, int productId, String product, String manufacturer,
			String serialNumber, int usagePage, int interfaceNumber) {

		/** Stable key used as the SDK connection name. */
		public String address() {
			return String.format("USB %04X:%04X%s", vendorId, productId,
					serialNumber == null || serialNumber.isBlank() ? "" : " #" + serialNumber.trim());
		}

		@Override
		public String toString() {
			String name = product == null || product.isBlank() ? "UHF RFID Reader" : product.trim();
			String sn = serialNumber == null || serialNumber.isBlank() ? "" : "  ·  SN " + serialNumber.trim();
			return String.format("%s  (%04X:%04X%s)", name, vendorId, productId, sn);
		}
	}

	private static HidServices services;

	private UsbReaders() {
	}

	private static synchronized HidServices services() {
		if (services == null) {
			HidServicesSpecification spec = new HidServicesSpecification();
			spec.setAutoStart(false);
			spec.setAutoShutdown(true);
			spec.setAutoDataRead(false);
			services = HidManager.getHidServices(spec);
		}
		return services;
	}

	/** Every attached HID interface matching the VID/PID, vendor-defined usage pages first. */
	public static List<Device> find(int vendorId, int productId) {
		List<Device> found = new ArrayList<>();
		for (HidDevice device : services().getAttachedHidDevices()) {
			if (device.getVendorId() == vendorId && device.getProductId() == productId) {
				found.add(new Device(device.getPath(), device.getVendorId(), device.getProductId(), device.getProduct(),
						device.getManufacturer(), device.getSerialNumber(), device.getUsagePage(),
						device.getInterfaceNumber()));
			}
		}
		// Windows refuses to open keyboard/mouse collections; the vendor-defined page (0xFF00+) is the data channel.
		found.sort(Comparator.comparingInt((Device d) -> (d.usagePage() & 0xFFFF) >= 0xFF00 ? 0 : 1));
		return found;
	}

	/** Every attached HID interface — used when the reader's VID/PID isn't the default one. */
	public static List<Device> all() {
		List<Device> found = new ArrayList<>();
		for (HidDevice device : services().getAttachedHidDevices()) {
			found.add(new Device(device.getPath(), device.getVendorId(), device.getProductId(), device.getProduct(),
					device.getManufacturer(), device.getSerialNumber(), device.getUsagePage(),
					device.getInterfaceNumber()));
		}
		return found;
	}

	/** Looks up the live HidDevice handle for a discovered interface. */
	public static HidDevice resolve(Device device) {
		for (HidDevice candidate : services().getAttachedHidDevices()) {
			if (candidate.getPath() != null && candidate.getPath().equals(device.path())) {
				return candidate;
			}
		}
		return null;
	}
}
