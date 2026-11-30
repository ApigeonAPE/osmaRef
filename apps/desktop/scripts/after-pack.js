const fs = require('node:fs');
const path = require('node:path');

/**
 * dxcompiler.dll (25.8 MB unpacked) only serves D3D12/WebGPU shader
 * compilation, which the app never uses. D3D11 keeps using
 * d3dcompiler_47.dll, and vk_swiftshader.dll stays as the no-GPU fallback.
 */
module.exports = async (context) => {
  if (context.electronPlatformName !== 'win32') return;
  fs.rmSync(path.join(context.appOutDir, 'dxcompiler.dll'), { force: true });
};
