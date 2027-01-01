// The DunneLens icon set (DunneCorp UI standard section 7): modelled icons, plus flat marks in the text
// colour (arrows, ticks, status signs, player controls). All are drawn in tools/icon/ui/shapes.mjs.
// Import named components from here (`import { X, Lens } from '@/components/ui/icons'`), or use
// <Icon name="..."/> when the icon is chosen at run time. See SOURCES.md.
import React from 'react';
import { MARKS, MODELLED } from './glyphs.generated';
import { makeMark, makeModelled, type IconComponent, type IconProps } from './Icon';

export type { IconComponent, IconProps } from './Icon';

export type IconName = (typeof MODELLED)[number] | keyof typeof MARKS;
export const ICON_NAMES: readonly IconName[] = [...MODELLED, ...(Object.keys(MARKS) as (keyof typeof MARKS)[])];

const ALL = Object.fromEntries([
  ...MODELLED.map((n) => [n, makeModelled(n)]),
  ...Object.entries(MARKS).map(([n, parts]) => [n, makeMark(n, parts)]),
]) as Record<IconName, IconComponent>;

export const {
  BookOpen,
  Compass,
  ImportTray,
  LensReading,
  Distilled,
  SourceText,
  Provenance,
  ReadAloud,
  Search,
  Folder,
  Settings,
  HelpCircle,
  Trash2,
  BookmarkPlus,
  Brain,
  Cat,
  Clipboard,
  ClipboardPaste,
  Clock,
  History,
  Cloud,
  Coffee,
  Cpu,
  Dossier,
  Download,
  Upload,
  Eye,
  EyeOff,
  Feather,
  FileText,
  FileUp,
  FolderInput,
  FolderPlus,
  Globe,
  HardDrive,
  Server,
  Headphones,
  Lens,
  Link2,
  ListOrdered,
  Monitor,
  Moon,
  Sun,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Ratio,
  Research,
  NoProvenance,
  Scissors,
  Share,
  Shield,
  ShieldCheck,
  Sliders,
  Sparkles,
  StickyNote,
  Terminal,
  TextSelect,
  Type,
  Volume2,
  Wand2,
  WifiOff,
  Zap,
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  GripVertical,
  Info,
  Link,
  Loader2,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  SkipBack,
  SkipForward,
  Square,
  Undo2,
  X,
  XCircle,
} = ALL;

/** An icon chosen by name at run time. */
export function Icon({ name, ...props }: IconProps & { name: IconName }) {
  return React.createElement(ALL[name], props);
}
