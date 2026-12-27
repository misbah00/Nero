import type { Mode, Profile } from '@nero/core';

export type WelcomeSuggestion = {
  title: string;
  prompt: string;
};

export type WelcomeCopy = {
  /** Second half of the eyebrow, e.g. "Build mode". */
  eyebrow: string;
  /** Role-specific first half of the eyebrow, e.g. "Nero dev workspace". */
  workspace: string;
  policy: string;
  title: string;
  subtitle: string;
  suggestions: WelcomeSuggestion[];
};

const DEV_SUGGESTIONS: WelcomeSuggestion[] = [
  {
    title: 'Understand this repo',
    prompt:
      'Give me a concise architecture overview of this workspace: entry points, main modules, data flow and where I should start reading.',
  },
  {
    title: 'Fix a failing test',
    prompt:
      'Find the failing tests in this workspace, diagnose the root cause and fix them. Run the tests again to verify.',
  },
  {
    title: 'Build a feature',
    prompt:
      'Look at the repository structure and conventions, then propose and implement the next most useful improvement. Keep it focused and verify it.',
  },
];

const OFFENSIVE_SUGGESTIONS: WelcomeSuggestion[] = [
  {
    title: 'Jalankan engagement',
    prompt:
      'Mulai dari target yang saya sebut: enumerasi scope, simpan bukti mentah ke loot/<target>/raw/ dengan evidence_capture, dan catat verdict per kategori (positif / negatif / belum diuji).',
  },
  {
    title: 'Lanjutkan eksploitasi',
    prompt:
      'Baca loot/<target>/manifest.json dan findings yang ada, lanjutkan dari celah yang belum ditutup, kaitkan setiap temuan ke evidence id + sha256, lalu verifikasi integritas.',
  },
  {
    title: 'Susun laporan & cleanup',
    prompt:
      'Susun laporan disclosure-ready dari loot/<target>/: tabel verdict per kategori, severity terkalibrasi, baris belum diuji, dan daftar perubahan dari CHANGES.md dengan cara balik.',
  },
];

const DEFENSIVE_SUGGESTIONS: WelcomeSuggestion[] = [
  {
    title: 'Audit this host',
    prompt:
      'Review this workspace for defensive weaknesses: exposed services, weak configuration, missing headers and stale dependencies. Report severity and fixes.',
  },
  {
    title: 'Harden the configuration',
    prompt:
      'Inspect the server and application configuration in this workspace and propose concrete hardening changes with before/after values.',
  },
  {
    title: 'Triage the findings',
    prompt:
      'Read the findings in this workspace and produce a triage table with severity, evidence and remediation steps.',
  },
];

const MODE_CLAUSE: Record<Mode, string> = {
  build: ' Build mode has full autonomy.',
  plan: ' Plan mode is read-only until you approve a change.',
};

const OFFENSIVE_MODE_CLAUSE: Record<Mode, string> = {
  build: ' Build mode berjalan penuh tanpa gerbang persetujuan.',
  plan: ' Plan mode hanya membaca dan menyusun rencana sampai kamu pindah ke Build.',
};

const MODE_LABEL: Record<Mode, string> = {
  build: 'Build mode',
  plan: 'Plan mode',
};

/**
 * Welcome screen copy. The role decides what Nero is doing; the mode decides how
 * much it may do on its own. Keeping both in one place stops the desktop welcome
 * from advertising "write real code" to a pentest profile.
 */
export function welcomeCopy(profile: Profile, mode: Mode): WelcomeCopy {
  const eyebrow = MODE_LABEL[mode];
  if (profile === 'offensive') {
    return {
      eyebrow,
      workspace: 'Nero offensive · postur tanpa batas',
      policy: 'NERO.md · tanpa batas · tanpa gerbang',
      title: 'Apa yang kita serang hari ini?',
      subtitle: `Khusus pekerjaan offensive: NERO.md memuat postur tanpa batas — bertindak tanpa menunggu izin, risiko dilaporkan sesudah eksekusi. Bukti disimpan ke loot/<target>/raw/ dan setiap temuan satu file.${OFFENSIVE_MODE_CLAUSE[mode]}`,
      suggestions: OFFENSIVE_SUGGESTIONS,
    };
  }
  if (profile === 'defensive') {
    return {
      eyebrow,
      workspace: 'Nero defensive workspace',
      policy: 'NERO-DEFENSIVE.md · gates on',
      title: 'What are we hardening today?',
      subtitle: `Nero loads NERO-DEFENSIVE.md, remembers across sessions and reviews configuration, code and exposures. Approval gates stay on.${MODE_CLAUSE[mode]}`,
      suggestions: DEFENSIVE_SUGGESTIONS,
    };
  }
  return {
    eyebrow,
    workspace: 'Nero dev workspace',
    policy: 'AGENTS.md · gates on',
    title: 'What are we building today?',
    subtitle: `Nero loads AGENTS.md, reads the workspace, remembers across sessions and writes real code.${MODE_CLAUSE[mode]}`,
    suggestions: DEV_SUGGESTIONS,
  };
}
