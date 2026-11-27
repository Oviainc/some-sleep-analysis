// Nemuno vitals — heart rate from a Bluetooth strap, nothing faked.
//
// A microphone cannot sense heart rate or blood oxygen, and Nemuno
// never pretends otherwise: no HR or SpO2 number in the app is ever
// estimated from sound. The two honest routes are:
// - heart rate: a real Bluetooth LE heart-rate strap or watch that
//   exposes the standard heart_rate service (0x180D), read live via
//   Web Bluetooth while the night records;
// - oxygen: no route from a browser page — the user reads a watch or
//   fingertip oximeter in the morning and types the number in by hand
//   (manual fields in app.js, stored as entered, labelled as entered).

// Parse one heart_rate_measurement notification (Bluetooth SIG spec):
// byte 0 is flags; bit 0 says the BPM value is uint16 (set) or uint8.
export function parseHeartRateMeasurement(view) {
  const flags = view.getUint8(0);
  if (flags & 0x01) return view.getUint16(1, true);
  return view.getUint8(1);
}

export function summariseHrSamples(samples) {
  // samples: [{ tSec, hr }] → { count, avg, min, max } or null
  if (!samples || samples.length === 0) return null;
  let sum = 0, min = Infinity, max = -Infinity;
  for (const s of samples) {
    sum += s.hr;
    if (s.hr < min) min = s.hr;
    if (s.hr > max) max = s.hr;
  }
  return {
    count: samples.length,
    avg: Math.round(sum / samples.length),
    min, max,
  };
}

// Connect to a heart-rate strap. onSample(bpm) fires per notification
// (about once a second on most straps). Resolves to { disconnect() }.
// Throws an Error with a plain message when Web Bluetooth is missing,
// the chooser is cancelled, or the device has no heart_rate service —
// the caller shows that message; nothing fails silently.
export async function connectHeartRate(onSample) {
  if (typeof navigator === "undefined" || !navigator.bluetooth) {
    throw new Error("Web Bluetooth is not available in this browser — heart-rate strap needs Chrome or Edge over https.");
  }
  const device = await navigator.bluetooth.requestDevice({
    filters: [{ services: ["heart_rate"] }],
  });
  const server = await device.gatt.connect();
  const service = await server.getPrimaryService("heart_rate");
  const characteristic = await service.getCharacteristic("heart_rate_measurement");
  await characteristic.startNotifications();
  const listener = (event) => {
    try { onSample(parseHeartRateMeasurement(event.target.value)); } catch { /* malformed packet — skip */ }
  };
  characteristic.addEventListener("characteristicvaluechanged", listener);
  return {
    deviceName: device.name || "heart-rate strap",
    disconnect() {
      try { characteristic.removeEventListener("characteristicvaluechanged", listener); } catch { /* already gone */ }
      try { if (device.gatt.connected) device.gatt.disconnect(); } catch { /* already gone */ }
    },
  };
}
