#!/usr/bin/env node

import cropSvgFile from './lib/cropper.js';

function printHelp() {
  console.log(`Usage: svg-crop-to-object <input.svg> [options]

Options:
  -h, --help        Show this message
  --suffix <text>   Rename output as <original><suffix>.svg (default: .cropped)
  --force           Overwrite the destination file if it already exists

Examples:
  svg-crop-to-object artwork.svg
  svg-crop-to-object logo.svg --suffix .trimmed
`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    printHelp();
    process.exit(1);
  }

  let inputPath;
  let suffix = '.cropped';
  let overwrite = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      printHelp();
      return;
    }

    if (arg === '--suffix') {
      const next = args[i + 1];
      if (!next || next.startsWith('-')) {
        console.error('Error: --suffix option requires a value.');
        process.exit(1);
      }
      suffix = next;
      i += 1;
      continue;
    }

    if (arg === '--force') {
      overwrite = true;
      continue;
    }

    if (!inputPath) {
      inputPath = arg;
      continue;
    }

    console.error(`Unexpected argument: ${arg}`);
    printHelp();
    process.exit(1);
  }

  if (!inputPath) {
    console.error('Error: missing input SVG path.');
    printHelp();
    process.exit(1);
  }

  try {
    const result = await cropSvgFile(inputPath, { outputSuffix: suffix, overwrite });
    console.log(`Cropped SVG written to: ${result.outputPath}`);
    console.log(`New size: ${result.width} × ${result.height}`);
  } catch (error) {
    console.error(`Failed to crop SVG: ${error.message}`);
    process.exit(1);
  }
}

main();

