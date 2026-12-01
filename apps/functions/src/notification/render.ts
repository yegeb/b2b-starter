import type { NotificationTemplate } from "./templates.ts";

/**
 * Rendering of one notification template (CMPE 48A task N2).
 *
 * Each `{{field}}` placeholder is replaced with the formatted value of the
 * content field. A value is inserted as it is and is never read as a
 * placeholder again. A placeholder without a value is an error of the
 * catalog, not of the message, so the render throws.
 */

export type RenderedEmail = {
  subject: string;
  /** Plain text with `\n` line breaks. */
  text: string;
};

const PLACEHOLDER = /\{\{([a-z_]+)\}\}/g;

/** The field names that `source` names in placeholders. */
export const placeholdersOf = (source: string): string[] =>
  [...source.matchAll(PLACEHOLDER)].map((match) => match[1]!);

const fill = (source: string, fields: Record<string, string>) =>
  source.replace(PLACEHOLDER, (_, name: string) => {
    if (!Object.hasOwn(fields, name)) {
      throw new RangeError(`the template names the unknown field ${name}`);
    }
    return fields[name]!;
  });

export const renderTemplate = (
  template: NotificationTemplate,
  fields: Record<string, string>
): RenderedEmail => ({
  subject: fill(template.subject, fields),
  text: fill(template.text, fields),
});
