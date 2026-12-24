import { parseArgv, parsePositiveInteger } from '../verify-cli.mjs';

const DEFAULT_OPTIONS = Object.freeze({
  skipBuild: false,
  keepData: false,
  json: false,
  help: false,
  outDir: null,
  width: 1512,
  height: 982,
  timeoutMs: 60000
});

export function parseCliArgs(argv = []) {
  return parseArgv(argv, {
    defaults: DEFAULT_OPTIONS,
    aliases: { '-h': '--help' },
    booleanOptions: {
      '--skip-build': 'skipBuild',
      '--keep-data': 'keepData',
      '--json': 'json',
      '--help': 'help'
    },
    valueOptions: {
      '--out-dir': { key: 'outDir' },
      '--width': { key: 'width', parse: parsePositiveInteger },
      '--height': { key: 'height', parse: parsePositiveInteger },
      '--timeout': { key: 'timeoutMs', parse: parsePositiveInteger }
    }
  });
}
