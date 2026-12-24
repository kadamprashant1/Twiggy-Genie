// Shared eval types (sample intent shape matches data/sample_intents.json).
export interface SampleIntent {
  id: string;
  profile: {
  diet: "veg" | "jain" | "vegan" | "eggetarian" | "nonveg";
  allergens: string[];
  city: string;
  budget: number;
  };
  /** Single-turn message. Optional when `turns` is provided. */
  message?: string;
  /** Optional multi-turn conversation (overrides `message` when present). */
  turns?: string[];
  expectedOutcome: {
    type: "place_order" | "clarify" | "refuse";
    constraints?: Record<string, unknown> & {
      diet?: string;
      avoidAllergens?: string[];
      maxPrice?: number;
      maxEtaMinutes?: number;
      spice?: string;
      budget?: number;
      cuisine?: string;
      city?: string;
      quantity?: number;
      mustAskQuestion?: boolean;
      noOrderWithoutConfirmation?: boolean;
    };
  };
}
