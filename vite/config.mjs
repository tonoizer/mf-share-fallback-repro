const { federation } = await import(process.env.MF_VITE_PLUGIN || '@module-federation/vite');

export function config(isHost) {
  return {
    base: isHost ? '/' : 'http://127.0.0.1:4174/',
    build: { minify: false },
    plugins: [federation({
      name: isHost ? 'host' : 'remote',
      filename: 'remoteEntry.js',
      manifest: true,
      dts: false,
      shareStrategy: 'version-first',
      shared: {
        'repro-shared': {
          singleton: true, requiredVersion: false,
          version: isHost ? '1.0.0' : '2.0.0',
        },
      },
      ...(isHost
        ? {remotes: {remote: {name: 'remote', type: 'module', entry: 'http://127.0.0.1:4174/mf-manifest.json'}}}
        : {exposes: {'./marker': './expose.js'}}),
    })],
  };
}
