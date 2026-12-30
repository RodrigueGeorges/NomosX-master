const STOP = new Set('the a an of and or to in on for with by at from is are was were be that this it its as not but who what when which has have had will would could than then into over under about after before their his her they'.split(' '));
export function keywords(text: string): string[] {
  return [...new Set((text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter(w => !STOP.has(w)))];
}
