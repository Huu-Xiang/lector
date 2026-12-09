import { addDaysToDateString } from './dates';
import type { Answer, VocabBand } from './vocab-test';

type Labels = { eyebrow: string; subtitle: string; chart: string; tagline: string; book: string };
export type VocabShareCardData = {
  locale: string;
  estimate: number;
  level: string;
  bands: { label: string; value: number }[];
  book?: string;
  url: string;
  labels: Labels;
};
export type WeeklyRecapShareCardData = {
  locale: string;
  days: { date: string; minutes: number; words: number }[];
  streak: number;
  labels: Labels;
};

export function buildBandScores(
  bands: ReadonlyArray<Pick<VocabBand, 'from' | 'to'>>,
  answers: readonly Answer[],
) {
  const size = Math.max(1, Math.ceil(bands.length / 8));
  return Array.from({ length: Math.ceil(bands.length / size) }, (_, index) => {
    const start = index * size;
    const group = bands.slice(start, start + size);
    const selected = answers.filter((a) => a.item.band >= start && a.item.band < start + size);
    return {
      label: `${group[0].from}–${group[group.length - 1].to}`,
      value: selected.length
        ? selected.filter((a) => a.choice === a.item.answer).length / selected.length
        : 0,
    };
  });
}

export function buildWeek(
  days: readonly { date: string; minutesRead: number; wordsRead: number }[],
  endDate: string,
) {
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDaysToDateString(endDate, i - 6);
    const matching = days.filter((day) => day.date === date);
    return {
      date,
      minutes: matching.reduce((sum, d) => sum + Math.max(0, d.minutesRead || 0), 0),
      words: matching.reduce((sum, d) => sum + Math.max(0, d.wordsRead || 0), 0),
    };
  });
}

export function truncateTitle(title: string, max = 48) {
  const chars = Array.from(title);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : title;
}

function canvas() {
  const element = document.createElement('canvas');
  element.width = 1080;
  element.height = 1920;
  const ctx = element.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.scale(2, 2);
  ctx.fillStyle = '#F7F4EC';
  ctx.fillRect(0, 0, 540, 960);
  ctx.strokeStyle = '#E6DFD1';
  ctx.lineWidth = 1;
  ctx.strokeRect(22, 22, 496, 916);
  return { element, ctx };
}
function text(
  ctx: CanvasRenderingContext2D,
  value: string,
  x: number,
  y: number,
  font: string,
  color = '#1F2421',
  maxWidth = 440,
) {
  ctx.fillStyle = color;
  ctx.font = font;
  ctx.fillText(value, x, y, maxWidth);
}
function badge(ctx: CanvasRenderingContext2D, value: string, y: number) {
  ctx.font = 'bold 17px sans-serif';
  const width = Math.min(420, ctx.measureText(value).width + 32);
  ctx.fillStyle = '#2D6A4F';
  ctx.beginPath();
  ctx.roundRect(50, y, width, 38, 19);
  ctx.fill();
  text(ctx, value, 66, y + 25, 'bold 17px sans-serif', '#FFFFFF', width - 32);
}
function footer(ctx: CanvasRenderingContext2D, url: string, tagline: string) {
  text(ctx, tagline, 50, 810, '20px Georgia, serif', '#5C635E');
  ctx.fillStyle = '#C86D51';
  ctx.beginPath();
  ctx.moveTo(50, 863);
  ctx.lineTo(50, 836);
  ctx.lineTo(62, 846);
  ctx.lineTo(74, 836);
  ctx.lineTo(74, 863);
  ctx.lineTo(62, 873);
  ctx.closePath();
  ctx.fill();
  text(ctx, url, 86, 860, 'bold 16px sans-serif', '#2D6A4F');
}
function bars(ctx: CanvasRenderingContext2D, values: { label: string; value: number }[]) {
  const max = Math.max(1, ...values.map((v) => v.value));
  const gap = 10;
  const width = (440 - gap * (values.length - 1)) / Math.max(1, values.length);
  values.forEach((v, i) => {
    const x = 50 + i * (width + gap);
    const h = Math.max(0, Math.min(1, v.value / max)) * 150;
    ctx.fillStyle = '#E6DFD1';
    ctx.fillRect(x, 570, width, 150);
    ctx.fillStyle = '#2D6A4F';
    ctx.fillRect(x, 720 - h, width, h);
    text(ctx, v.label, x, 743, '11px sans-serif', '#5C635E', width);
  });
}
function toBlob(element: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    element.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed'))),
      'image/png',
    ),
  );
}
export async function renderVocabShareCard(data: VocabShareCardData): Promise<Blob> {
  const { element, ctx } = canvas();
  const number = new Intl.NumberFormat(data.locale).format(Math.round(data.estimate));
  text(ctx, data.labels.eyebrow, 50, 100, 'bold 18px sans-serif', '#2D6A4F');
  text(ctx, number, 50, 238, 'bold 100px Georgia, serif');
  text(ctx, data.labels.subtitle, 50, 280, '22px sans-serif', '#5C635E');
  badge(ctx, `CEFR ${data.level}`, 320);
  text(ctx, data.labels.chart, 50, 530, 'bold 18px sans-serif');
  bars(ctx, data.bands);
  if (data.book)
    text(
      ctx,
      `${data.labels.book}: ${truncateTitle(data.book)}`,
      50,
      438,
      '20px Georgia, serif',
      '#5C635E',
    );
  footer(ctx, data.url, data.labels.tagline);
  return toBlob(element);
}
export async function renderWeeklyRecapShareCard(data: WeeklyRecapShareCardData): Promise<Blob> {
  const { element, ctx } = canvas();
  const fmt = new Intl.NumberFormat(data.locale);
  const minutes = data.days.reduce((s, d) => s + d.minutes, 0);
  const words = data.days.reduce((s, d) => s + d.words, 0);
  text(ctx, data.labels.eyebrow, 50, 100, 'bold 18px sans-serif', '#2D6A4F');
  text(
    ctx,
    `${data.days[0]?.date ?? ''} – ${data.days[data.days.length - 1]?.date ?? ''}`,
    50,
    140,
    '18px sans-serif',
    '#5C635E',
  );
  text(ctx, `${fmt.format(minutes)} ${data.labels.subtitle}`, 50, 238, 'bold 76px Georgia, serif');
  text(
    ctx,
    data.labels.book.replace('{count}', fmt.format(words)),
    50,
    280,
    '22px sans-serif',
    '#5C635E',
  );
  if (data.streak > 0)
    badge(ctx, data.labels.chart.replace('{count}', fmt.format(data.streak)), 320);
  bars(
    ctx,
    data.days.map((d) => ({
      label: new Intl.DateTimeFormat(data.locale, { weekday: 'short', timeZone: 'UTC' }).format(
        new Date(`${d.date}T12:00:00Z`),
      ),
      value: d.minutes,
    })),
  );
  footer(ctx, 'readfox.app', data.labels.tagline);
  return toBlob(element);
}
export async function shareOrDownloadCard(
  blob: Blob,
  filename: string,
  shareText: string,
): Promise<'shared' | 'downloaded'> {
  const file = new File([blob], filename, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] }) && navigator.share) {
    try {
      await navigator.share({ files: [file], text: shareText });
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) throw error;
    }
    return 'shared';
  }
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return 'downloaded';
}
