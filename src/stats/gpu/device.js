// WebGPU in the statistics worker: one adapter and device, requested on first
// use and dropped if the device is lost (the next request asks again).
// Returns null where WebGPU is missing or refuses, so callers use the CPU.

let pending = null;

async function open() {
  const gpu = self.navigator?.gpu;
  if (!gpu) return null;
  const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) return null;
  // Ask for the adapter's storage limits, up to 1 GiB: the defaults (128 MiB
  // per binding) are enough for most jobs, and larger ones are split.
  const cap = (name) => Math.min(adapter.limits[name], 1 << 30);
  const device = await adapter.requestDevice({
    requiredLimits: {
      maxStorageBufferBindingSize: cap("maxStorageBufferBindingSize"),
      maxBufferSize: cap("maxBufferSize"),
    },
  });
  device.lost.then(() => {
    pending = null;
  });
  const info = adapter.info || {};
  return {
    device,
    limits: device.limits,
    name: [info.vendor, info.architecture || info.device].filter(Boolean).join(" ") || "GPU",
    fallback: info.isFallbackAdapter === true,
  };
}

/** { device, limits, name, fallback } or null; one request at a time, reused. */
export function gpuDevice() {
  if (!pending)
    pending = open().catch((error) => {
      console.warn("WebGPU:", error);
      pending = null;
      return null;
    });
  return pending;
}

/** Copies a storage buffer's first `bytes` back to the CPU. */
export async function readBack(device, buffer, bytes) {
  const staging = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(buffer, 0, staging, 0, bytes);
  device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const copy = staging.getMappedRange().slice(0);
  staging.unmap();
  staging.destroy();
  return copy;
}

/** A storage buffer holding `data` (a typed array), padded to 4 bytes. */
export function storage(device, data, extra = 0) {
  const size = Math.max(16, Math.ceil(data.byteLength / 4) * 4);
  const buffer = device.createBuffer({
    size,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | extra,
    mappedAtCreation: true,
  });
  new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  buffer.unmap();
  return buffer;
}
