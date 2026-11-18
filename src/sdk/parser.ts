
import { logger } from '../utils/logger.js';
import { ModeManager } from '../services/domain/ModeManager.js';

function stripCodeFences(text: string): string {
  const match = text.match(/^\s*```(?:xml)?\s*\n([\s\S]*?)\n```\s*$/i);
  return match ? match[1] : text;
}

export interface ParsedObservation {
  type: string;
  title: string | null;
  subtitle: string | null;
  facts: string[];
  narrative: string | null;
  concepts: string[];
  files_read: string[];
  files_modified: string[];
}

export interface ParsedSummary {
  request: string | null;
  investigated: string | null;
  learned: string | null;
  completed: string | null;
  next_steps: string | null;
  notes: string | null;
  skipped?: boolean;
  skip_reason?: string | null;
}

const OBSERVATION_TITLE_MAX_GRAPHEMES = 120;
const OBSERVATION_TITLE_TRUNCATE_AT = 117;
const observationGraphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export type ParseResult =
  | {
      valid: true;
      observations: ParsedObservation[];
      summary: ParsedSummary | null;
      schemaDrift?: string[];
    }
  | { valid: false };

const OBSERVATION_SCHEMA_TAGS = new Set([
  'type', 'title', 'subtitle', 'narrative', 'facts', 'fact', 'concepts', 'concept',
  'files_read', 'files_modified', 'file',
]);

export function parseAgentXml(raw: string, correlationId?: string | number): ParseResult {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { valid: false };
  }

  raw = stripCodeFences(raw);

  const firstRoot = /<(observation|summary)\b/i.exec(raw);
  const skipMatch = /<skip_summary(?:\s+reason="([^"]*)")?\s*\/>/i.exec(raw);
  if (skipMatch && (!firstRoot || skipMatch.index < firstRoot.index)) {
    return {
      valid: true,
      observations: [],
      summary: {
        request: null,
        investigated: null,
        learned: null,
        completed: null,
        next_steps: null,
        notes: null,
        skipped: true,
        skip_reason: skipMatch[1] === undefined ? null : decodeXmlReferences(skipMatch[1]),
      },
    };
  }

  if (!firstRoot) {
    return { valid: false };
  }

  const rootName = firstRoot[1].toLowerCase();
  if (rootName === 'observation') {
    const schemaDrift = new Set<string>();
    const observations = parseObservationBlocks(raw, correlationId, schemaDrift);
    if (observations.length === 0) {
      return { valid: false };
    }
    return {
      valid: true,
      observations,
      summary: null,
      ...(schemaDrift.size > 0 ? { schemaDrift: [...schemaDrift].sort() } : {}),
    };
  }

  const summary = parseSummaryBlock(raw, correlationId);
  if (!summary) {
    return { valid: false };
  }
  return { valid: true, observations: [], summary };
}

function parseObservationBlocks(
  text: string,
  correlationId?: string | number,
  schemaDrift?: Set<string>,
): ParsedObservation[] {
  const observations: ParsedObservation[] = [];

  const observationRegex = /<observation\s*>([\s\S]*?)<\/observation\s*>/gi;

  let match;
  while ((match = observationRegex.exec(text)) !== null) {
    const obsContent = match[1];

    const type = extractTypeField(obsContent);
    const title = unwrapLabelWrappedTitle(extractField(obsContent, 'title'));
    const subtitle = extractField(obsContent, 'subtitle');
    const narrative = extractField(obsContent, 'narrative');
    const facts = extractArrayElements(obsContent, 'facts', 'fact');
    const concepts = extractArrayElements(obsContent, 'concepts', 'concept');
    const files_read = extractArrayElements(obsContent, 'files_read', 'file');
    const files_modified = extractArrayElements(obsContent, 'files_modified', 'file');

    const mode = ModeManager.getInstance().getActiveMode();
    const validTypes = mode.observation_types.map(t => t.id);
    const fallbackType = validTypes[0];
    let finalType = fallbackType;
    if (type) {
      finalType = type;
      if (!validTypes.includes(type)) {
        logger.error('PARSER', `Invalid observation type: ${type}, preserving emitted type`, { correlationId });
      }
    } else {
      logger.error('PARSER', `Observation missing type field, defaulting to the first declared type: "${fallbackType}"`, { correlationId });
    }

    const cleanedConcepts = concepts
      .map(c => {
        const colonIndex = c.indexOf(':');
        return (colonIndex === -1 ? c : c.slice(0, colonIndex)).trim();
      })
      .filter(c => c !== '' && c !== finalType);
    let finalTitle = title;
    let finalNarrative = narrative;

    if (cleanedConcepts.length !== concepts.length) {
      logger.debug('PARSER', 'Removed observation type from concepts array', {
        correlationId,
        type: finalType,
        originalConcepts: concepts,
        cleanedConcepts
      });
    }

    if (!title && !narrative && facts.length === 0 && cleanedConcepts.length === 0) {
      const salvageNarrative = extractUnstructuredObservationText(obsContent);
      if (!salvageNarrative) {
        logger.warn('PARSER', 'Skipping empty observation (all content fields null)', {
          correlationId,
          type: finalType
        });
        continue;
      }

      const salvage = extractObservationFallback(salvageNarrative);
      finalTitle = salvage.title;
      finalNarrative = salvage.narrative;
      for (const tag of obsContent.matchAll(/<\/?([A-Za-z_][\w-]*)\b[^>]*>/g)) {
        const name = tag[1].toLowerCase();
        if (!OBSERVATION_SCHEMA_TAGS.has(name)) schemaDrift?.add(name);
      }
      logger.warn('PARSER', 'Salvaged unstructured observation prose as narrative', {
        correlationId,
        type: finalType,
        chars: salvageNarrative.length
      });
    }

    observations.push({
      type: finalType,
      title: finalTitle,
      subtitle,
      facts,
      narrative: finalNarrative,
      concepts: cleanedConcepts,
      files_read,
      files_modified
    });
  }

  return observations;
}

function parseSummaryBlock(text: string, correlationId?: string | number): ParsedSummary | null {
  const summaryRegex = /<summary>([\s\S]*?)<\/summary>/i;
  const summaryMatch = summaryRegex.exec(text);
  if (!summaryMatch) return null;

  const summaryContent = summaryMatch[1];

  const request = extractField(summaryContent, 'request');
  const investigated = extractField(summaryContent, 'investigated');
  const learned = extractField(summaryContent, 'learned');
  const completed = extractField(summaryContent, 'completed');
  const next_steps = extractField(summaryContent, 'next_steps');
  const notes = extractField(summaryContent, 'notes'); 

  if (!request && !investigated && !learned && !completed && !next_steps && !notes) {
    logger.warn('PARSER', 'Summary block has no sub-tags — rejecting false positive', { correlationId });
    return null;
  }

  return {
    request,
    investigated,
    learned,
    completed,
    next_steps,
    notes,
  };
}

const LABEL_WRAPPED_TITLE = /^\[\*\*title\*\*:\s*([\s\S]+?)\s*\]$/;

function unwrapLabelWrappedTitle(title: string | null): string | null {
  if (title === null) return null;
  const match = LABEL_WRAPPED_TITLE.exec(title);
  if (!match) return title;
  const inner = match[1].trim();
  return inner === '' ? title : inner;
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXmlReferences(value: string): string {
  return value.replace(/<!\[CDATA\[[\s\S]*?\]\]>|&(?:amp|lt|gt|quot|apos|#(?:x[0-9a-fA-F]+|[0-9]+));/g, reference => {
    if (reference.startsWith('<![CDATA[')) return reference;
    const name = reference.slice(1, -1);
    if (!name.startsWith('#')) return XML_ENTITIES[name];
    const codePoint = name.startsWith('#x') ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    if (codePoint === 9 || codePoint === 10 || codePoint === 13 ||
        (codePoint >= 0x20 && codePoint <= 0xD7FF) ||
        (codePoint >= 0xE000 && codePoint <= 0xFFFD) ||
        (codePoint >= 0x10000 && codePoint <= 0x10FFFF)) {
      return String.fromCodePoint(codePoint);
    }
    return reference;
  });
}

function extractField(content: string, fieldName: string): string | null {
  const regex = new RegExp(`<${fieldName}>([\\s\\S]*?)</${fieldName}>`, 'i');
  const match = regex.exec(content);
  if (!match) return null;

  const trimmed = decodeXmlReferences(match[1].trim());
  return trimmed.trim() === '' ? null : trimmed;
}

/**
 * The type is a single id, so no markup belongs in it. Models sometimes close
 * it with a stray tag and re-open it (`<type>bugfix</parameter> <type>discovery</type>`),
 * or restart the whole observation mid-type. The last `<type>` opened before
 * the first `</type>` is the value the model settled on; any tag left inside
 * it is dropped.
 */
function extractTypeField(content: string): string | null {
  const match = /<type>((?:(?!<type>)[\s\S])*?)<\/type>/i.exec(content);
  if (!match) return null;

  const value = decodeXmlReferences(match[1].replace(/<\/?[A-Za-z_][\w-]*\b[^>]*>/g, '')).trim();
  return value === '' ? null : value;
}

function extractArrayElements(content: string, arrayName: string, elementName: string): string[] {
  const elements: string[] = [];

  const arrayRegex = new RegExp(`<${arrayName}>([\\s\\S]*?)</${arrayName}>`, 'i');
  const arrayMatch = arrayRegex.exec(content);

  if (!arrayMatch) {
    return elements;
  }

  const arrayContent = arrayMatch[1];

  const elementRegex = new RegExp(`<${elementName}>([\\s\\S]*?)</${elementName}>`, 'gi');
  let elementMatch;
  while ((elementMatch = elementRegex.exec(arrayContent)) !== null) {
    const trimmed = decodeXmlReferences(elementMatch[1].trim());
    if (trimmed.trim()) {
      elements.push(trimmed);
    }
  }

  return elements;
}

function extractUnstructuredObservationText(content: string): string | null {
  if (/<\/?(summary|skip_summary)\b/i.test(content)) {
    return null;
  }

  const stripped = content
    .replace(
      /<(type|title|subtitle|narrative|facts|concepts|files_read|files_modified)(?:\s*\/>|>[\s\S]*?<\/\1>)/gi,
      ' '
    )
    .replace(/<[^>]+>/g, ' ')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
    .join('\n')
    .trim();

  return stripped === '' ? null : stripped;
}

function extractObservationFallback(text: string): { title: string; narrative: string | null } {
  const lines = text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '');
  const firstLine = lines[0] ?? text.trim();
  const firstLineGraphemes = Array.from(observationGraphemeSegmenter.segment(firstLine), part => part.segment);
  const hasOverflow = firstLineGraphemes.length > OBSERVATION_TITLE_MAX_GRAPHEMES;
  const title = hasOverflow
    ? `${firstLineGraphemes.slice(0, OBSERVATION_TITLE_TRUNCATE_AT).join('')}...`
    : firstLine;
  const narrativeLines = hasOverflow
    ? [firstLineGraphemes.slice(OBSERVATION_TITLE_TRUNCATE_AT).join('').trim(), ...lines.slice(1)]
    : lines.slice(1);
  const narrative = narrativeLines
    .filter(line => line !== '')
    .join('\n')
    .trim();

  return {
    title,
    narrative: narrative === '' ? null : narrative,
  };
}
