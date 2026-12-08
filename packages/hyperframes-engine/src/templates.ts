export interface HyperframesTemplate {
  id: string;
  kind: 'caption' | 'lower_third';
  category: string;
  name: string;
  fontFamily: string;
  fontWeight: number;
  primaryColor: string;
  accentColor: string;
  backgroundColor: string;
  animation: 'pop_scale' | 'slide_up' | 'glow_pulse' | 'typewriter' | 'elastic_bounce' | 'fade_sweep';
  yAnchorPct: number;
}

const CAPTION_FAMILIES = [
  { slug: 'kinetic_neon', label: 'Kinetic Neon', font: 'Inter, system-ui, sans-serif', weight: 800, anim: 'glow_pulse' as const },
  { slug: 'karaoke_pop', label: 'Karaoke Pop', font: 'Plus Jakarta Sans, system-ui, sans-serif', weight: 900, anim: 'pop_scale' as const },
  { slug: 'editorial_serif', label: 'Editorial Serif', font: 'Georgia, serif', weight: 700, anim: 'fade_sweep' as const },
  { slug: 'glass_pill', label: 'Glass Pill', font: 'Inter, system-ui, sans-serif', weight: 700, anim: 'slide_up' as const },
  { slug: 'creator_bold', label: 'Creator Bold', font: 'Impact, system-ui, sans-serif', weight: 900, anim: 'elastic_bounce' as const },
  { slug: 'typewriter_code', label: 'Typewriter Studio', font: 'ui-monospace, monospace', weight: 600, anim: 'typewriter' as const },
  { slug: 'cinema_sub', label: 'Cinema Subtitle', font: 'system-ui, sans-serif', weight: 600, anim: 'fade_sweep' as const },
  { slug: 'broadcast_ribbon', label: 'Broadcast Ribbon', font: 'Inter, system-ui, sans-serif', weight: 800, anim: 'slide_up' as const },
];

const COLOR_PALETTES = [
  { suffix: 'sky', primary: '#f8fafc', accent: '#38bdf8', bg: 'rgba(15, 23, 42, 0.78)' },
  { suffix: 'emerald', primary: '#ffffff', accent: '#34d399', bg: 'rgba(6, 78, 59, 0.78)' },
  { suffix: 'amber', primary: '#ffffff', accent: '#fbbf24', bg: 'rgba(24, 24, 27, 0.85)' },
  { suffix: 'violet', primary: '#f5f3ff', accent: '#a78bfa', bg: 'rgba(30, 27, 75, 0.82)' },
  { suffix: 'rose', primary: '#fff1f2', accent: '#fb7185', bg: 'rgba(15, 23, 42, 0.84)' },
  { suffix: 'cyan', primary: '#ecfeff', accent: '#22d3ee', bg: 'rgba(8, 51, 68, 0.82)' },
  { suffix: 'lime', primary: '#ffffff', accent: '#a3e635', bg: 'rgba(9, 9, 11, 0.88)' },
  { suffix: 'gold', primary: '#fefce8', accent: '#facc15', bg: 'rgba(23, 23, 23, 0.85)' },
  { suffix: 'coral', primary: '#ffffff', accent: '#fb923c', bg: 'rgba(17, 24, 39, 0.84)' },
  { suffix: 'ice', primary: '#0f172a', accent: '#0284c7', bg: 'rgba(248, 250, 252, 0.92)' },
];

// 8 * 10 = 80 caption templates (> 75 requirement)
export const CAPTION_TEMPLATES: HyperframesTemplate[] = CAPTION_FAMILIES.flatMap((fam) =>
  COLOR_PALETTES.map((pal, idx) => ({
    id: `caption_${fam.slug}_${String(idx + 1).padStart(2, '0')}`,
    kind: 'caption' as const,
    category: fam.slug,
    name: `${fam.label} — ${pal.suffix.toUpperCase()}`,
    fontFamily: fam.font,
    fontWeight: fam.weight,
    primaryColor: pal.primary,
    accentColor: pal.accent,
    backgroundColor: pal.bg,
    animation: fam.anim,
    yAnchorPct: 82,
  }))
);

const LOWER_THIRD_FAMILIES = [
  { slug: 'keynote_card', label: 'Keynote Speaker Card', anim: 'slide_up' as const },
  { slug: 'news_ticker', label: 'Live News Lower-Third', anim: 'fade_sweep' as const },
  { slug: 'minimal_accent', label: 'Minimal Accent Bar', anim: 'slide_up' as const },
  { slug: 'founder_badge', label: 'Founder Title Badge', anim: 'pop_scale' as const },
  { slug: 'chapter_banner', label: 'Chapter Opener Banner', anim: 'elastic_bounce' as const },
  { slug: 'metric_callout', label: 'KPI Metric Callout', anim: 'glow_pulse' as const },
  { slug: 'social_handle', label: 'Creator Handle Pill', anim: 'pop_scale' as const },
  { slug: 'brand_bug', label: 'Brand Corner Ribbon', anim: 'fade_sweep' as const },
];

// 8 * 8 = 64 lower-third templates (> 63 requirement)
export const LOWER_THIRD_TEMPLATES: HyperframesTemplate[] = LOWER_THIRD_FAMILIES.flatMap((fam) =>
  COLOR_PALETTES.slice(0, 8).map((pal, idx) => ({
    id: `lower_third_${fam.slug}_${String(idx + 1).padStart(2, '0')}`,
    kind: 'lower_third' as const,
    category: fam.slug,
    name: `${fam.label} — ${pal.suffix.toUpperCase()}`,
    fontFamily: 'Inter, system-ui, sans-serif',
    fontWeight: 700,
    primaryColor: pal.primary,
    accentColor: pal.accent,
    backgroundColor: pal.bg,
    animation: fam.anim,
    yAnchorPct: 74,
  }))
);

export const ALL_HYPERFRAMES_TEMPLATES: HyperframesTemplate[] = [
  ...CAPTION_TEMPLATES,
  ...LOWER_THIRD_TEMPLATES,
];

export function findHyperframesTemplate(templateId: string): HyperframesTemplate {
  // O(1) Map lookup: the old linear scan over all 144 templates ran on every
  // layer of every frame (60x/sec), i.e. ~8,600 comparisons/sec per layer.
  return TEMPLATE_BY_ID.get(templateId) || CAPTION_TEMPLATES[0];
}

const TEMPLATE_BY_ID: Map<string, HyperframesTemplate> = new Map(
  ALL_HYPERFRAMES_TEMPLATES.map((t) => [t.id, t]),
);
