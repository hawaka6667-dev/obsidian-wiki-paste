// @machine:
// Converts KaTeX visual .katex-html DOM trees into LaTeX when .katex-mathml annotations are missing.
// Handles superscripts/subscripts (.msupsub/.vlist-t), fractions, roots, accents, matrices, operators, and spacing.

import {
  ACCENT_MAP,
  KNOWN_OPERATORS,
  escapeLatexText,
  mapMathCharacters,
  wrapLatexBraces,
} from "./mathml-to-latex";

type AtomRole = "ord" | "rel" | "bin" | "punct" | "open" | "close" | "supsub" | "space" | "op";

interface KatexPart {
  tex: string;
  role: AtomRole;
}

interface VlistRow {
  el: Element;
  top: number | null;
  pstrutHeight: number | null;
}

const KATEX_STRONG_SELECTOR = ".msupsub, .vlist-t, .mfrac, .sqrt, .op-limits, .accent, .overline, .underline, .mtable";
const KATEX_ATOM_CLASSES = new Set([
  "mord",
  "mrel",
  "mbin",
  "mop",
  "mopen",
  "mclose",
  "mpunct",
  "minner",
  "mspace",
  "msupsub",
  "mfrac",
  "sqrt",
  "op-limits",
  "accent",
  "overline",
  "underline",
  "mtable",
]);

function parseCssEm(styleText: string | null, property: string): number | null {
  if (!styleText) {
    return null;
  }
  const match = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*(-?\\d+(?:\\.\\d+)?)em`, "i").exec(styleText);
  return match ? Number.parseFloat(match[1]) : null;
}

function isKatexIgnoredElement(el: Element): boolean {
  const tag = el.localName.toLowerCase();
  if (tag === "svg") {
    return true;
  }
  return (
    el.classList.contains("strut")
    || el.classList.contains("pstrut")
    || el.classList.contains("vlist-s")
    || el.classList.contains("frac-line")
    || el.classList.contains("overline-line")
    || el.classList.contains("underline-line")
    || el.classList.contains("nulldelimiter")
    || el.classList.contains("hide-tail")
    || el.classList.contains("svg-align")
  );
}

function hasOwnKatexClass(el: Element): boolean {
  for (const cls of Array.from(el.classList)) {
    if (KATEX_ATOM_CLASSES.has(cls)) {
      return true;
    }
  }
  return false;
}

function isTransparentKatexWrapper(el: Element): boolean {
  if (el.localName.toLowerCase() !== "span" || hasOwnKatexClass(el) || el.children.length === 0) {
    return false;
  }
  return Array.from(el.children).every(
    (child) => isKatexAtomElement(child) || isKatexIgnoredElement(child),
  );
}

function appendElementParts(el: Element, parts: KatexPart[]): void {
  if (isKatexIgnoredElement(el) || el.classList.contains("katex-mathml")) {
    return;
  }
  if (isTransparentKatexWrapper(el) || el.classList.contains("base")) {
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 3) {
        const text = (child.textContent ?? "").replace(/[\u00a0\u200b-\u200d\ufeff]/g, "").trim();
        if (text) {
          parts.push({ tex: mapMathCharacters(text), role: "ord" });
        }
      } else if (child.nodeType === 1) {
        appendElementParts(child as Element, parts);
      }
    }
    return;
  }
  const part = convertElement(el);
  if (part.tex) {
    parts.push(part);
  }
}

function getAtomRole(el: Element): AtomRole {
  if (el.classList.contains("msupsub")) {
    return "supsub";
  }
  if (el.classList.contains("mspace")) {
    return "space";
  }
  if (el.classList.contains("mrel")) {
    return "rel";
  }
  if (el.classList.contains("mbin")) {
    return "bin";
  }
  if (el.classList.contains("mpunct")) {
    return "punct";
  }
  if (el.classList.contains("mopen")) {
    return "open";
  }
  if (el.classList.contains("mclose")) {
    return "close";
  }
  if (el.classList.contains("mop")) {
    return "op";
  }
  return "ord";
}

function extractVlistRows(container: Element): { rows: VlistRow[]; hasT2: boolean } {
  const vlistT = container.querySelector(".vlist-t");
  const hasT2 = Boolean(vlistT?.classList.contains("vlist-t2"));
  const vlist = container.querySelector(".vlist-r > .vlist") ?? container.querySelector(".vlist");
  if (!vlist) {
    return { rows: [], hasT2 };
  }

  const rows: VlistRow[] = Array.from(vlist.children).map((rowEl) => {
    const pstrut = Array.from(rowEl.children).find((child) => child.classList.contains("pstrut"));
    return {
      el: rowEl,
      top: parseCssEm(rowEl.getAttribute("style"), "top"),
      pstrutHeight: parseCssEm(pstrut?.getAttribute("style") ?? null, "height"),
    };
  });

  return { rows, hasT2 };
}

function convertRowContent(rowEl: Element): string {
  const parts: KatexPart[] = [];
  for (const child of Array.from(rowEl.childNodes)) {
    if (child.nodeType === 3) {
      const text = (child.textContent ?? "").replace(/[\u00a0\u200b-\u200d\ufeff]/g, "").trim();
      if (text) {
        parts.push({ tex: mapMathCharacters(text), role: "ord" });
      }
      continue;
    }
    if (child.nodeType === 1) {
      const el = child as Element;
      appendElementParts(el, parts);
    }
  }
  return joinKatexParts(parts);
}

function joinKatexParts(parts: KatexPart[]): string {
  let out = "";
  let prevRole: AtomRole | null = null;

  for (const part of parts) {
    const tex = part.tex;
    if (!tex) {
      continue;
    }

    if (part.role === "supsub") {
      out += tex;
      prevRole = "supsub";
      continue;
    }

    if (part.role === "space") {
      if (tex === " ") {
        if (out && !out.endsWith(" ")) {
          prevRole = "space";
        }
        continue;
      }
      if (out && !out.endsWith(" ")) {
        out += " ";
      }
      out += tex;
      prevRole = "space";
      continue;
    }

    if (out) {
      const isUnaryBin = part.role === "bin" && (
        prevRole === null
        || prevRole === "open"
        || prevRole === "rel"
        || prevRole === "bin"
        || prevRole === "punct"
        || prevRole === "space"
      );
      const needsSpace =
        prevRole === "rel"
        || (part.role === "rel")
        || (prevRole === "bin" && !isUnaryBin)
        || (part.role === "bin" && !isUnaryBin)
        || (prevRole === "punct" && part.role !== "close" && part.role !== "punct")
        || (/[,;]$/.test(out) && part.role !== "close" && part.role !== "punct" && !/^[.,;:!?)\]}_^'\s]/.test(tex))
        || (/[=<>]$/.test(out) && part.role !== "close" && part.role !== "punct" && !/^[.,;:!?)\]}_^'\s]/.test(tex))
        || (prevRole === "space" && !/^[.,;:!?)\]}_^']/.test(tex))
        || (prevRole === "op" && /^[A-Za-z0-9\\]/.test(tex))
        || (/\\[A-Za-z]+$/.test(out) && /^[A-Za-z]/.test(tex));

      if (needsSpace && !out.endsWith(" ")) {
        out += " ";
      }
    }

    out += tex;
    prevRole = part.role;
  }

  return out;
}

function convertMspace(el: Element): string {
  const style = el.getAttribute("style");
  const width = parseCssEm(style, "margin-right") ?? parseCssEm(style, "width");
  if (width === null || width <= 0) {
    return "";
  }
  if (width >= 1.8) {
    return "\\qquad";
  }
  if (width >= 0.9) {
    return "\\quad";
  }
  return " ";
}

function convertMsupsub(el: Element): string {
  const { rows, hasT2 } = extractVlistRows(el);
  const nonEmpty = rows
    .map((row, index) => ({ ...row, index, tex: convertRowContent(row.el) }))
    .filter((row) => row.tex.length > 0);

  if (nonEmpty.length === 0) {
    return "";
  }

  if (nonEmpty.length === 1) {
    const only = nonEmpty[0];
    const hasBaselineOffset = only.pstrutHeight !== null && only.top !== null;
    const isSubscript = hasBaselineOffset
      ? only.pstrutHeight! + only.top! >= -0.05
      : hasT2;
    return isSubscript
      ? `_${wrapLatexBraces(only.tex)}`
      : `^${wrapLatexBraces(only.tex)}`;
  }

  const sorted = [...nonEmpty].sort((a, b) => {
    if (a.top !== null && b.top !== null) {
      return a.top - b.top;
    }
    return b.index - a.index;
  });
  const sup = sorted[0].tex;
  const sub = sorted[sorted.length - 1].tex;
  return `_${wrapLatexBraces(sub)}^${wrapLatexBraces(sup)}`;
}

function convertOpLimits(el: Element): string {
  const { rows } = extractVlistRows(el);
  if (rows.length === 0) {
    return convertChildren(el);
  }

  const opIndex = rows.findIndex((row) => Boolean(row.el.querySelector(".mop")));
  if (opIndex === -1) {
    return convertChildren(el);
  }

  const base = convertRowContent(rows[opIndex].el);
  const lower = rows
    .slice(0, opIndex)
    .map((row) => convertRowContent(row.el))
    .filter(Boolean)
    .join(" ");
  const upper = rows
    .slice(opIndex + 1)
    .map((row) => convertRowContent(row.el))
    .filter(Boolean)
    .join(" ");

  let result = base;
  if (lower) {
    result += `_${wrapLatexBraces(lower)}`;
  }
  if (upper) {
    result += `^${wrapLatexBraces(upper)}`;
  }
  return result;
}

function convertMfrac(el: Element): string {
  const { rows } = extractVlistRows(el);
  if (rows.length === 0) {
    return convertChildren(el);
  }

  const lineIndex = rows.findIndex((row) => Boolean(row.el.querySelector(".frac-line")));
  if (lineIndex === -1) {
    return convertChildren(el);
  }

  const fracLine = rows[lineIndex].el.querySelector(".frac-line");
  const isBinom = (fracLine?.getAttribute("style") ?? "").includes("border-bottom-width:0px");
  const den = rows
    .slice(0, lineIndex)
    .map((row) => convertRowContent(row.el))
    .filter(Boolean)
    .join(" ");
  const num = rows
    .slice(lineIndex + 1)
    .map((row) => convertRowContent(row.el))
    .filter(Boolean)
    .join(" ");

  return isBinom ? `\\binom{${num}}{${den}}` : `\\frac{${num}}{${den}}`;
}

function convertSqrt(el: Element): string {
  const rootEl = el.querySelector(".root");
  const indexTex = rootEl ? convertChildren(rootEl) : "";
  const { rows } = extractVlistRows(el);
  let radicand = "";

  if (rows.length > 0) {
    radicand = rows
      .map((row) => convertRowContent(row.el))
      .filter(Boolean)
      .join(" ");
  } else {
    const parts: KatexPart[] = [];
    for (const child of Array.from(el.children)) {
      if (child === rootEl || isKatexIgnoredElement(child)) {
        continue;
      }
      const part = convertElement(child);
      if (part.tex) {
        parts.push(part);
      }
    }
    radicand = joinKatexParts(parts);
  }

  return indexTex ? `\\sqrt[${indexTex}]{${radicand}}` : `\\sqrt{${radicand}}`;
}

function convertAccent(el: Element): string {
  const { rows } = extractVlistRows(el);
  if (rows.length === 0) {
    return convertChildren(el);
  }

  let base = "";
  let accentRaw = "";
  for (const row of rows) {
    const accentBody = row.el.querySelector(".accent-body");
    if (accentBody) {
      accentRaw = (accentBody.textContent ?? "").replace(/[\u00a0\u200b-\u200d\ufeff]/g, "").trim();
    } else {
      const content = convertRowContent(row.el);
      if (content) {
        base = content;
      }
    }
  }

  if (!base) {
    return convertChildren(el);
  }

  const cmd = ACCENT_MAP[accentRaw] ?? (accentRaw === "¯" ? "\\bar" : null);
  return cmd ? `${cmd}{${base}}` : base;
}

function convertMtable(el: Element): string {
  const columns = Array.from(el.children).filter((child) =>
    Array.from(child.classList).some((cls) => cls.startsWith("col-align-")),
  );
  if (columns.length === 0) {
    return convertChildren(el);
  }

  const colRows = columns.map((col) => {
    const { rows } = extractVlistRows(col);
    return [...rows]
      .sort((a, b) => {
        if (a.top !== null && b.top !== null) {
          return a.top - b.top;
        }
        return 0;
      })
      .map((row) => convertRowContent(row.el));
  });

  const rowCount = Math.max(...colRows.map((rows) => rows.length), 0);
  if (rowCount === 0) {
    return "";
  }

  const lines: string[] = [];
  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const cells = colRows.map((rows) => rows[rowIndex] ?? "");
    lines.push(cells.join(" & "));
  }
  return `\\begin{matrix} ${lines.join(" \\\\ ")} \\end{matrix}`;
}

function wrapFontStyle(el: Element, tex: string): string {
  if (!tex) {
    return "";
  }
  if (el.classList.contains("mathbb")) {
    return `\\mathbb{${tex}}`;
  }
  if (el.classList.contains("mathcal")) {
    return `\\mathcal{${tex}}`;
  }
  if (el.classList.contains("mathbf")) {
    return `\\mathbf{${tex}}`;
  }
  if (el.classList.contains("mathsf")) {
    return `\\mathsf{${tex}}`;
  }
  if (el.classList.contains("mathtt")) {
    return `\\mathtt{${tex}}`;
  }
  if (el.classList.contains("boldsymbol")) {
    return `\\boldsymbol{${tex}}`;
  }
  return tex;
}

function convertChildren(el: Element): string {
  const parts: KatexPart[] = [];
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === 3) {
      const text = (child.textContent ?? "").replace(/[\u00a0\u200b-\u200d\ufeff]/g, "").trim();
      if (text) {
        parts.push({ tex: mapMathCharacters(text), role: "ord" });
      }
      continue;
    }
    if (child.nodeType === 1) {
      const childEl = child as Element;
      appendElementParts(childEl, parts);
    }
  }
  return joinKatexParts(parts);
}

function convertElement(el: Element): KatexPart {
  if (isKatexIgnoredElement(el) || el.classList.contains("katex-mathml")) {
    return { tex: "", role: "ord" };
  }

  if (el.classList.contains("mspace")) {
    return { tex: convertMspace(el), role: "space" };
  }
  if (el.classList.contains("msupsub")) {
    return { tex: convertMsupsub(el), role: "supsub" };
  }
  if (el.classList.contains("op-limits")) {
    return { tex: convertOpLimits(el), role: "op" };
  }
  if (el.classList.contains("mfrac")) {
    return { tex: convertMfrac(el), role: "ord" };
  }
  if (el.classList.contains("sqrt")) {
    return { tex: convertSqrt(el), role: "ord" };
  }
  if (el.classList.contains("overline")) {
    return { tex: `\\overline{${convertChildren(el)}}`, role: "ord" };
  }
  if (el.classList.contains("underline")) {
    return { tex: `\\underline{${convertChildren(el)}}`, role: "ord" };
  }
  if (el.classList.contains("accent")) {
    return { tex: convertAccent(el), role: "ord" };
  }
  if (el.classList.contains("mtable")) {
    return { tex: convertMtable(el), role: "ord" };
  }
  if (el.classList.contains("text")) {
    const raw = (el.textContent ?? "").replace(/\u00a0/g, " ").replace(/[\u200b-\u200d\ufeff]/g, "");
    return raw.trim() ? { tex: `\\text{${escapeLatexText(raw)}}`, role: "ord" } : { tex: "", role: "ord" };
  }

  const role = getAtomRole(el);
  if (el.children.length === 0) {
    const raw = (el.textContent ?? "").replace(/[\u00a0\u200b-\u200d\ufeff]/g, "").trim();
    if (!raw) {
      return { tex: "", role };
    }
    if (el.classList.contains("mop") && KNOWN_OPERATORS.has(raw)) {
      return { tex: `\\${raw}`, role: "op" };
    }
    if (el.classList.contains("mbin") && raw === "mod") {
      return { tex: "\\bmod", role: "bin" };
    }
    const mapped = mapMathCharacters(raw);
    if (el.classList.contains("mathrm") && /^[A-Za-z]{2,}$/.test(raw) && !KNOWN_OPERATORS.has(raw)) {
      return { tex: `\\mathrm{${raw}}`, role };
    }
    return { tex: wrapFontStyle(el, mapped), role };
  }

  const inner = convertChildren(el);
  if (el.classList.contains("mop") && KNOWN_OPERATORS.has(inner)) {
    return { tex: `\\${inner}`, role: "op" };
  }
  return { tex: wrapFontStyle(el, inner), role };
}

export function isKatexAtomElement(el: Element): boolean {
  for (const cls of Array.from(el.classList)) {
    if (KATEX_ATOM_CLASSES.has(cls)) {
      return true;
    }
  }
  if (el.localName.toLowerCase() === "span" && el.children.length > 0) {
    return Array.from(el.children).every(
      (child) => isKatexAtomElement(child) || isKatexIgnoredElement(child),
    );
  }
  return false;
}

export function hasStrongKatexStructure(root: Element): boolean {
  return Boolean(
    root.classList.contains("katex-html")
    || root.classList.contains("base")
    || root.querySelector(KATEX_STRONG_SELECTOR),
  );
}

export function katexHtmlToLatex(container: Element): string {
  const katexHtml = container.classList.contains("katex-html")
    ? container
    : container.querySelector(".katex-html");
  const target = katexHtml ?? container;
  return convertChildren(target).replace(/\s{2,}/g, " ").trim();
}

export function katexNodesToLatex(nodes: Element[]): string {
  const parts: KatexPart[] = [];
  for (const node of nodes) {
    appendElementParts(node, parts);
  }
  return joinKatexParts(parts).replace(/\s{2,}/g, " ").trim();
}
