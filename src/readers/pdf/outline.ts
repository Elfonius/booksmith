/**
 * PDF table-of-contents (outline) resolution.
 *
 * PDF.js `getOutline()` nodes carry in the `dest` field either a direct destination array
 * or a **named destination**. To make the panel clickable we resolve each
 * node to a 1-based page. A node whose destination cannot be resolved is skipped; its
 * resolvable children are kept at the same depth (no information loss).
 *
 * An error or a missing outline returns an empty array: the contents never take the reading flow down.
 * The module is pure; the PDF.js dependency is only structural, and it is unit-tested
 * with a fake source.
 */

import type { OutlineItem } from '../engine';

/** Flat outline node the panel draws (the format-independent type is in `../engine`). */
export type { OutlineItem };

/** The narrow face of a PDF.js `getOutline()` node that we need. */
export interface PdfOutlineNode {
  title: string;
  dest: unknown;
  items?: readonly PdfOutlineNode[];
}

/** The PDF.js document face needed to resolve the outline. */
export interface OutlineSource {
  readonly numPages: number;
  getOutline(): Promise<readonly PdfOutlineNode[] | null>;
  getDestination(name: string): Promise<unknown>;
  getPageIndex(ref: unknown): Promise<number>;
}

/** Converts the first item of the destination array to a page number; null if unresolvable. */
async function pageOfDestination(
  destination: unknown,
  source: OutlineSource,
): Promise<number | null> {
  if (!Array.isArray(destination) || destination.length === 0) return null;
  const first: unknown = destination[0];
  let index: number;
  if (typeof first === 'number') {
    index = first;
  } else {
    try {
      index = await source.getPageIndex(first);
    } catch {
      return null;
    }
  }
  if (!Number.isInteger(index) || index < 0 || index >= source.numPages) return null;
  return index + 1;
}

/** Expands a named destination into an array; null if the name cannot be resolved. */
async function resolveDestination(destination: unknown, source: OutlineSource): Promise<unknown> {
  if (typeof destination !== 'string') return destination;
  try {
    return await source.getDestination(destination);
  } catch {
    return null;
  }
}

async function resolveNode(
  node: PdfOutlineNode,
  source: OutlineSource,
  depth: number,
  seen: Set<PdfOutlineNode>,
): Promise<OutlineItem[]> {
  if (seen.has(node)) return [];
  seen.add(node);

  const destination = await resolveDestination(node.dest, source);
  const page = await pageOfDestination(destination, source);
  const children: OutlineItem[] = [];
  const childDepth = page === null ? depth : depth + 1;
  for (const child of node.items ?? []) {
    children.push(...(await resolveNode(child, source, childDepth, seen)));
  }

  // The node itself has no destination: skipped, resolvable children are kept at the same depth
  // (subtree information is not lost).
  if (page === null) return children;
  return [{ title: node.title, page, depth, children }];
}

/**
 * Converts the outline to a nested `OutlineItem` tree. If PDF.js is missing, the outline is missing
 * or reading errors, returns an empty array (never throws).
 */
export async function readOutline(source: OutlineSource): Promise<OutlineItem[]> {
  let nodes: readonly PdfOutlineNode[] | null;
  try {
    nodes = await source.getOutline();
  } catch {
    return [];
  }
  if (!Array.isArray(nodes) || nodes.length === 0) return [];

  const seen = new Set<PdfOutlineNode>();
  const items: OutlineItem[] = [];
  for (const node of nodes) {
    items.push(...(await resolveNode(node, source, 0, seen)));
  }
  return items;
}
