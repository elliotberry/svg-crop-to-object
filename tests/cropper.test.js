import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DOMParser, XMLSerializer} from '@xmldom/xmldom';
import cropSvgFile from '../lib/cropper.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const FIXTURES = {
  original: path.resolve(__dirname, '../test.svg'),
  cropped: path.resolve(__dirname, '../test.cropped.svg'),
};

test('crops the bundled sample SVG to the expected bounds', async () => {
  await withTempDir(async (tempDir) => {
    const outputPath = path.join(tempDir, 'output.svg');
    const result = await cropSvgFile(FIXTURES.original, {outputPath, overwrite: true});

    assertApproximately(result.width, 164.887, 0.001);
    assertApproximately(result.height, 133.214, 0.001);

    const actual = await fs.readFile(outputPath, 'utf8');
    const expected = await fs.readFile(FIXTURES.cropped, 'utf8');
    assert.equal(normalizeSvg(actual), normalizeSvg(expected));
  });
});

test('supports custom suffixes when persisting cropped SVGs', async () => {
  await withTempDir(async (tempDir) => {
    const tempInput = path.join(tempDir, 'example.svg');
    await fs.copyFile(FIXTURES.original, tempInput);

    const result = await cropSvgFile(tempInput, {outputSuffix: '-trimmed', overwrite: true});
    const expectedOutputPath = path.join(tempDir, 'example-trimmed.svg');
    assert.equal(result.outputPath, expectedOutputPath);

    const actual = await fs.readFile(expectedOutputPath, 'utf8');
    const expected = await fs.readFile(FIXTURES.cropped, 'utf8');
    assert.equal(normalizeSvg(actual), normalizeSvg(expected));
  });
});

async function withTempDir(callback) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svg-crop-'));
  try {
    return await callback(tempDir);
  } finally {
    await fs.rm(tempDir, {recursive: true, force: true});
  }
}

function normalizeSvg(markup) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(markup, 'image/svg+xml');
  const parseError = doc.getElementsByTagName('parsererror')[0];
  if (parseError) {
    throw new Error('Invalid SVG content encountered during normalization.');
  }
  return new XMLSerializer().serializeToString(doc);
}

function assertApproximately(actual, expected, tolerance) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `Expected ${actual} to be within ${tolerance} of ${expected}`);
}
