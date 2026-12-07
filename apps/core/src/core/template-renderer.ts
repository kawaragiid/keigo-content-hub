import type { ScrapedItemRecord, TemplateRecord } from '@keigo/contracts';

export function buildSafeAllowedMentions(mentionRoleId?: string | null): {
  parse: [];
  roles: string[];
} {
  return {
    parse: [],
    roles: mentionRoleId ? [mentionRoleId] : [],
  };
}

export function renderTemplate(
  template: TemplateRecord | null,
  item: Pick<
    ScrapedItemRecord,
    'archiveCode' | 'authorName' | 'caption' | 'contentType' | 'platform' | 'sourceUrl'
  >,
  options?: {
    customCaption?: string | null;
    maxLength?: number;
  },
): {
  renderedText: string;
  captionUsed: string;
} {
  const captionUsed = (options?.customCaption ?? item.caption ?? '').trim();
  const bodyFormat = template?.bodyFormat?.trim() || '{{caption}}';
  const replacements: Record<string, string> = {
    '{{caption}}': captionUsed,
    '{{source_name}}': item.authorName,
    '{{source_url}}': item.sourceUrl ?? '',
    '{{archive_code}}': item.archiveCode,
    '{{platform}}': item.platform.toUpperCase(),
    '{{content_type}}': item.contentType,
  };

  let body = bodyFormat;
  for (const [token, value] of Object.entries(replacements)) {
    body = body.split(token).join(value);
  }

  const sections: string[] = [];
  if (template?.header?.trim()) sections.push(applyTokens(template.header.trim(), replacements));
  if (body.trim()) sections.push(body.trim());
  if (template?.footer?.trim()) sections.push(applyTokens(template.footer.trim(), replacements));

  let renderedText = sections.join('\n\n').trim();
  const maxLen = options?.maxLength ?? 4000;
  if (renderedText.length > maxLen) {
    renderedText = `${renderedText.slice(0, maxLen - 3)}...`;
  }

  return { renderedText, captionUsed };
}

function applyTokens(text: string, replacements: Record<string, string>): string {
  let out = text;
  for (const [token, value] of Object.entries(replacements)) {
    out = out.split(token).join(value);
  }
  return out;
}
