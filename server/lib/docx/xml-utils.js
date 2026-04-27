// Re-exports the shared OOXML XML helpers from the pptx package.
//
// The pptx and docx editors mutate different XML grammars but share the same
// serialisation contract: preserve attribute order, force xml:space="preserve"
// on whitespace-bracketed text runs (a:t for pptx, w:t for docx — both have
// localName 't'), self-close empty elements. xml-utils.js was written generic
// enough to handle both, so the docx pipeline imports it directly rather than
// duplicating ~270 lines.

export {
  parseXml,
  serializeXml,
  localNameOf,
  findFirst,
  findAll,
  getAttr,
  setAttr,
  removeAttr,
  getText,
  setText,
  createElement,
  XML_DECL
} from '../pptx/xml-utils.js';
