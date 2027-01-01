/** CSS custom highlights; this TypeScript's DOM library does not have them yet. */
declare class Highlight {
  constructor(...ranges: AbstractRange[]);
}

declare namespace CSS {
  /** Missing in Safari before 17.2. */
  const highlights: {
    set: (name: string, highlight: Highlight) => void;
    delete: (name: string) => boolean;
  };
}
