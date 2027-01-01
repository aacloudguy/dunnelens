import { ThemePreference } from '../../types/domain';

export type OnboardingStep = 1 | 2 | 3 | 4 | 5;

export interface ArchetypeBook {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  badgeColor: string;
  description: string;
  features: string[];
  iconName: 'sparkles' | 'history' | 'cpu' | 'cat' | 'book' | 'compass' | 'brain';
}

export interface OnboardingWizardProps {
  onClose: () => void;
}

export interface OnboardingState {
  step: OnboardingStep;
  direction: 'forward' | 'backward';
  selectedTheme: ThemePreference;
  aiProvider: 'openrouter' | 'local';
  openrouterApiKey: string;
  openrouterModel: string;
  localPreset: 'ollama' | 'lmstudio' | 'custom';
  localBaseUrl: string;
  localModel: string;
  starterPackStatus: 'idle' | 'installing' | 'installed' | 'skipped';
  starterPackProgress: number;
  isSaving: boolean;
  error: string | null;
}

export const STARTER_ARCHETYPES: ArchetypeBook[] = [
  {
    id: 'cats',
    title: 'The Curious World of Cats',
    subtitle: 'Ethology & Evolutionary Biology',
    badge: 'BIOLOGY ARCHIVE',
    badgeColor: 'border-line bg-subtle text-ink-muted',
    description: 'Sensory neurobiology, obligate hypercarnivory, and commensal domestication in Felis catus.',
    features: ['Evolutionary Genomics', 'Anatomical Diagrams', 'Ethology Research'],
    iconName: 'cat',
  },
  {
    id: 'reading',
    title: 'The Art and Science of Reading',
    subtitle: 'Cognitive Neuroscience & Orthography',
    badge: 'NEUROSCIENCE',
    badgeColor: 'border-line bg-subtle text-ink-muted',
    description: 'Neuronal recycling, the Visual Word Form Area, and how primate visual circuits decode text.',
    features: ['Neuronal Recycling', 'Cognitive Science', 'Reading Fluency'],
    iconName: 'book',
  },
  {
    id: 'asterion',
    title: 'The Asterion Expedition',
    subtitle: 'Deep Pelagic Hard Sci-Fi',
    badge: 'HARD SCI-FI',
    badgeColor: 'border-line bg-subtle text-ink-muted',
    description: 'Pelagic exploration narrative 41 kilometers beneath Asterion-IV investigating deep ocean acoustic signals.',
    features: ['Hard Sci-Fi Narrative', 'Acoustic Spectra', 'Deep Pelagic'],
    iconName: 'compass',
  },
  {
    id: 'ml',
    title: 'Machine Learning Field Notes',
    subtitle: 'Applied Engineering & Empirical Risk',
    badge: 'MACHINE LEARNING',
    badgeColor: 'border-line bg-subtle text-ink-muted',
    description: 'Empirical risk minimization, feature leakage mitigation, and mathematical derivations on turbine telemetry.',
    features: ['Mathematical Proofs', 'Empirical Risk', 'Turbine Telemetry'],
    iconName: 'brain',
  },
];
