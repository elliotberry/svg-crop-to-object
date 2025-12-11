import fs from 'fs/promises';
import path from 'node:path';
import {DOMParser, XMLSerializer} from '@xmldom/xmldom';
import svgpath from 'svgpath';
import pathBounds from './svg-path-bounds.js';

const IDENTITY_MATRIX = [1, 0, 0, 1, 0, 0];
const EPSILON = 1e-9;
const NON_RENDERING_TAGS = new Set([
  'defs',
  'clipPath',
  'mask',
  'pattern',
  'symbol',
  'style',
  'script',
  'title',
  'desc',
  'metadata',
]);

const TRANSFORM_REGEX = /([a-zA-Z]+)\(([^)]*)\)/g;

async function cropSvgFile(inputPath, options = {}) {
  if (!inputPath) {
    throw new Error('An input SVG path is required.');
  }

  const absoluteInputPath = path.resolve(inputPath);
  const svgMarkup = await fs.readFile(absoluteInputPath, 'utf8');
  const parser = new DOMParser();
  const document = parser.parseFromString(svgMarkup, 'image/svg+xml');
  const parseError = document.getElementsByTagName('parsererror')[0];
  if (parseError) {
    throw new Error('Unable to parse SVG content.');
  }

  const svgElement = document.getElementsByTagName('svg')[0];
  if (!svgElement) {
    throw new Error('The provided file does not contain an <svg> root element.');
  }

  const context = { document, stack: new Set() };
  const bounds = accumulateChildrenBounds(svgElement, IDENTITY_MATRIX, context);
  if (!bounds) {
    throw new Error('No drawable elements were found inside the SVG.');
  }

  const width = bounds.maxX - bounds.minX;
  const height = bounds.maxY - bounds.minY;
  if (!isFinite(width) || !isFinite(height) || width <= EPSILON || height <= EPSILON) {
    throw new Error('Computed bounds appear to have zero area.');
  }

  wrapSvgContentWithTranslation(svgElement, -bounds.minX, -bounds.minY);
  updateViewport(svgElement, width, height);

  const outputPath = resolveOutputPath(absoluteInputPath, options);
  await ensureOutputAvailability(outputPath, options.overwrite);

  const serialized = new XMLSerializer().serializeToString(document);
  await fs.writeFile(outputPath, serialized, 'utf8');

  return { outputPath, width, height };
}

function accumulateChildrenBounds({firstChild}, matrix, context, options = {}) {
  let combined = null;
  for (let child = firstChild; child; child = child.nextSibling) {
    const childBounds = computeNodeBounds(child, matrix, context, options);
    combined = mergeBounds(combined, childBounds);
  }
  return combined;
}

function computeNodeBounds(node, parentMatrix, context, options = {}) {
  if (!node || node.nodeType !== 1) {
    return null;
  }

  const tag = node.nodeName && node.nodeName.toString().toLowerCase();
  if (!tag) {
    return null;
  }

  if (NON_RENDERING_TAGS.has(tag) && options.skipNonRendering !== false) {
    return null;
  }

  if (options.ignoreVisibility !== true) {
    const display = node.getAttribute('display');
    if (display && display.trim() === 'none') {
      return null;
    }
    const visibility = node.getAttribute('visibility');
    if (visibility && visibility.trim() === 'hidden') {
      return null;
    }
    const opacity = node.getAttribute('opacity');
    if (opacity && !isNaN(Number(opacity)) && Number(opacity) === 0) {
      return null;
    }
  }

  const transformAttr = node.getAttribute('transform') || '';
  const localMatrix = parseTransform(transformAttr);
  const nodeMatrix = multiplyMatrices(parentMatrix, localMatrix);

  let bounds = getNodeGeometryBounds(node, nodeMatrix, context);
  for (let child = node.firstChild; child; child = child.nextSibling) {
    const childBounds = computeNodeBounds(child, nodeMatrix, context, options);
    bounds = mergeBounds(bounds, childBounds);
  }

  return bounds;
}

function getNodeGeometryBounds(node, matrix, context) {
  const tag = node.nodeName.toLowerCase();

  switch (tag) {
    case 'rect':
      return rectBounds(node, matrix);
    case 'circle':
      return circleBounds(node, matrix);
    case 'ellipse':
      return ellipseBounds(node, matrix);
    case 'line':
      return lineBounds(node, matrix);
    case 'polyline':
    case 'polygon':
      return polyBounds(node, matrix);
    case 'path':
      return pathDataBounds(node, matrix);
    case 'image':
      return imageBounds(node, matrix);
    case 'use':
      return useBounds(node, matrix, context);
    default:
      return null;
  }
}

function rectBounds(node, matrix) {
  const x = parseNumber(node.getAttribute('x'), 0);
  const y = parseNumber(node.getAttribute('y'), 0);
  const width = parseNumber(node.getAttribute('width'));
  const height = parseNumber(node.getAttribute('height'));
  if (width <= 0 || height <= 0) {
    return null;
  }
  const points = [
    { x, y },
    { x: x + width, y },
    { x, y: y + height },
    { x: x + width, y: y + height },
  ];
  return boundsFromPoints(transformPoints(points, matrix));
}

function circleBounds(node, matrix) {
  const cx = parseNumber(node.getAttribute('cx'), 0);
  const cy = parseNumber(node.getAttribute('cy'), 0);
  const r = parseNumber(node.getAttribute('r'));
  if (r <= 0) {
    return null;
  }
  const points = [
    { x: cx - r, y: cy - r },
    { x: cx + r, y: cy - r },
    { x: cx - r, y: cy + r },
    { x: cx + r, y: cy + r },
  ];
  return boundsFromPoints(transformPoints(points, matrix));
}

function ellipseBounds(node, matrix) {
  const cx = parseNumber(node.getAttribute('cx'), 0);
  const cy = parseNumber(node.getAttribute('cy'), 0);
  const rx = parseNumber(node.getAttribute('rx'));
  const ry = parseNumber(node.getAttribute('ry'));
  if (rx <= 0 || ry <= 0) {
    return null;
  }
  const points = [
    { x: cx - rx, y: cy - ry },
    { x: cx + rx, y: cy - ry },
    { x: cx - rx, y: cy + ry },
    { x: cx + rx, y: cy + ry },
  ];
  return boundsFromPoints(transformPoints(points, matrix));
}

function lineBounds(node, matrix) {
  const x1 = parseNumber(node.getAttribute('x1'));
  const y1 = parseNumber(node.getAttribute('y1'));
  const x2 = parseNumber(node.getAttribute('x2'));
  const y2 = parseNumber(node.getAttribute('y2'));
  const points = [
    { x: x1, y: y1 },
    { x: x2, y: y2 },
  ];
  return boundsFromPoints(transformPoints(points, matrix));
}

function polyBounds(node, matrix) {
  const points = parsePoints(node.getAttribute('points'));
  if (!points.length) {
    return null;
  }
  return boundsFromPoints(transformPoints(points, matrix));
}

function pathDataBounds(node, matrix) {
  const d = node.getAttribute('d');
  if (!d) {
    return null;
  }
  try {
    const transformedPath = svgpath(d).matrix(matrix).toString();
    const [minX, minY, maxX, maxY] = pathBounds(transformedPath);
    if (
      [minX, minY, maxX, maxY].some((value) => !isFinite(value))
      || maxX - minX < EPSILON
      || maxY - minY < EPSILON
    ) {
      return null;
    }
    return { minX, minY, maxX, maxY };
  } catch (error) {
    return null;
  }
}

function imageBounds(node, matrix) {
  const x = parseNumber(node.getAttribute('x'), 0);
  const y = parseNumber(node.getAttribute('y'), 0);
  const width = parseNumber(node.getAttribute('width'));
  const height = parseNumber(node.getAttribute('height'));
  if (width <= 0 || height <= 0) {
    return null;
  }
  const points = [
    { x, y },
    { x: x + width, y },
    { x, y: y + height },
    { x: x + width, y: y + height },
  ];
  return boundsFromPoints(transformPoints(points, matrix));
}

function useBounds(node, matrix, context) {
  const href = node.getAttribute('href') || node.getAttribute('xlink:href');
  if (!href || !href.startsWith('#')) {
    return null;
  }

  const referenced = context.document.getElementById(href.slice(1));
  if (!referenced) {
    return null;
  }

  const x = parseNumber(node.getAttribute('x'), 0);
  const y = parseNumber(node.getAttribute('y'), 0);
  const translate = createTranslateMatrix(x, y);
  const combinedMatrix = multiplyMatrices(matrix, translate);

  if (context.stack.has(referenced)) {
    return null;
  }

  context.stack.add(referenced);
  const referencedOptions = { skipNonRendering: false };
  const bounds = computeNodeBounds(referenced, combinedMatrix, context, referencedOptions);
  context.stack.delete(referenced);

  return bounds;
}

function transformPoints(points, matrix) {
  return points.map(({x, y}) => applyMatrixToPoint(matrix, x, y));
}

function applyMatrixToPoint(matrix, x, y) {
  return {
    x: matrix[0] * x + matrix[2] * y + matrix[4],
    y: matrix[1] * x + matrix[3] * y + matrix[5],
  };
}

function boundsFromPoints(points) {
  if (!points || !points.length) {
    return null;
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  points.forEach(({x, y}) => {
    if (!isFinite(x) || !isFinite(y)) {
      return;
    }
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  });

  if (!isFinite(minX) || !isFinite(minY) || !isFinite(maxX) || !isFinite(maxY)) {
    return null;
  }

  return { minX, minY, maxX, maxY };
}

function mergeBounds(a, b) {
  if (!a) {
    return b || null;
  }
  if (!b) {
    return a;
  }
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

function wrapSvgContentWithTranslation(svgElement, shiftX, shiftY) {
  if (Math.abs(shiftX) < EPSILON && Math.abs(shiftY) < EPSILON) {
    return;
  }

  const document = svgElement.ownerDocument;
  const wrapper = document.createElement('g');
  wrapper.setAttribute('transform', `translate(${formatNumber(shiftX)} ${formatNumber(shiftY)})`);

  const nodesToWrap = [];
  for (let child = svgElement.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1 && child.nodeName.toLowerCase() === 'defs') {
      continue;
    }
    nodesToWrap.push(child);
  }

  if (!nodesToWrap.length) {
    return;
  }

  nodesToWrap.forEach((node) => wrapper.appendChild(node));
  svgElement.appendChild(wrapper);
}

function updateViewport(svgElement, width, height) {
  svgElement.setAttribute('viewBox', `0 0 ${formatNumber(width)} ${formatNumber(height)}`);
  svgElement.setAttribute('width', formatLength(svgElement.getAttribute('width'), width));
  svgElement.setAttribute('height', formatLength(svgElement.getAttribute('height'), height));
  if (svgElement.hasAttribute('x')) {
    svgElement.setAttribute('x', '0');
  }
  if (svgElement.hasAttribute('y')) {
    svgElement.setAttribute('y', '0');
  }
}

function formatLength(existingAttr, numericValue) {
  const formattedNumber = formatNumber(numericValue);
  if (!existingAttr) {
    return formattedNumber;
  }
  const match = existingAttr.trim().match(/^(-?\d*\.?\d+)([a-z%]*)$/i);
  if (!match) {
    return formattedNumber;
  }
  const [, , unit] = match;
  return `${formattedNumber}${unit}`;
}

function formatNumber(value) {
  if (!isFinite(value)) {
    return '0';
  }
  if (Math.abs(value) < EPSILON) {
    return '0';
  }
  return Number.parseFloat(value.toFixed(6)).toString();
}

function resolveOutputPath(inputPath, options) {
  if (options && options.outputPath) {
    return path.resolve(options.outputPath);
  }
  const suffix = options && typeof options.outputSuffix === 'string' && options.outputSuffix.length
    ? options.outputSuffix
    : '.cropped';
  const parsed = path.parse(inputPath);
  const extension = parsed.ext || '.svg';
  return path.join(parsed.dir, `${parsed.name}${suffix}${extension}`);
}

async function ensureOutputAvailability(outputPath, overwrite) {
  try {
    await fs.access(outputPath);
    if (!overwrite) {
      throw new Error(`Output file already exists: ${outputPath}. Use --force to overwrite it.`);
    }
  } catch (error) {
    if (error.code === 'ENOENT') {
      return;
    }
    if (overwrite) {
      return;
    }
    throw error;
  }
}

function parseNumber(value, fallback = 0) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parsePoints(pointsAttr) {
  if (!pointsAttr) {
    return [];
  }
  const parts = pointsAttr.trim().split(/[\s,]+/);
  const points = [];
  for (let i = 0; i < parts.length; i += 2) {
    const x = Number.parseFloat(parts[i]);
    const y = Number.parseFloat(parts[i + 1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      continue;
    }
    points.push({ x, y });
  }
  return points;
}

function parseTransform(transformString) {
  if (!transformString || !transformString.trim()) {
    return IDENTITY_MATRIX;
  }

  let currentMatrix = IDENTITY_MATRIX;
  let match;
  TRANSFORM_REGEX.lastIndex = 0;
  while ((match = TRANSFORM_REGEX.exec(transformString)) !== null) {
    const type = match[1];
    const rawParams = match[2].trim();
    const values = rawParams
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((number) => Number.parseFloat(number))
      .filter((number) => Number.isFinite(number));

    switch (type) {
      case 'translate': {
        const tx = values[0] || 0;
        const ty = values.length > 1 ? values[1] : 0;
        currentMatrix = multiplyMatrices(currentMatrix, createTranslateMatrix(tx, ty));
        break;
      }
      case 'scale': {
        const sx = values.length ? values[0] : 1;
        const sy = values.length > 1 ? values[1] : sx;
        currentMatrix = multiplyMatrices(currentMatrix, createScaleMatrix(sx, sy));
        break;
      }
      case 'rotate': {
        const angle = values[0] || 0;
        if (values.length > 2) {
          const cx = values[1];
          const cy = values[2];
          const matrix = multiplyMatrices(
            multiplyMatrices(createTranslateMatrix(cx, cy), createRotateMatrix(angle)),
            createTranslateMatrix(-cx, -cy),
          );
          currentMatrix = multiplyMatrices(currentMatrix, matrix);
        } else {
          currentMatrix = multiplyMatrices(currentMatrix, createRotateMatrix(angle));
        }
        break;
      }
      case 'skewX': {
        const angle = values[0] || 0;
        currentMatrix = multiplyMatrices(currentMatrix, createSkewXMatrix(angle));
        break;
      }
      case 'skewY': {
        const angle = values[0] || 0;
        currentMatrix = multiplyMatrices(currentMatrix, createSkewYMatrix(angle));
        break;
      }
      case 'matrix': {
        if (values.length === 6) {
          currentMatrix = multiplyMatrices(currentMatrix, values);
        }
        break;
      }
      default:
        break;
    }
  }
  return currentMatrix;
}

function multiplyMatrices(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function createTranslateMatrix(tx, ty) {
  return [1, 0, 0, 1, tx, ty];
}

function createScaleMatrix(sx, sy) {
  return [sx, 0, 0, sy, 0, 0];
}

function createRotateMatrix(angle) {
  const radians = (angle * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return [cos, sin, -sin, cos, 0, 0];
}

function createSkewXMatrix(angle) {
  const radians = (angle * Math.PI) / 180;
  return [1, 0, Math.tan(radians), 1, 0, 0];
}

function createSkewYMatrix(angle) {
  const radians = (angle * Math.PI) / 180;
  return [1, Math.tan(radians), 0, 1, 0, 0];
}

export default cropSvgFile;


