export type ImageDropContext = Readonly<{
  target: 'folder' | 'file' | 'editor';
  documentName: string | null;
  documentFolder?: string;
  destinationName?: string;
  destinationInDocumentFolder?: boolean;
}>;

export type ImageDropPlan = Readonly<{
  subfolder?: string;
  stem?: string;
  numbering?: 'dash' | 'dash2';
  insert: boolean;
}>;

export type ImageImportEvent = Readonly<{
  target: ImageDropContext['target'];
  filenames: readonly string[];
  failed: number;
}>;

/** Host-side extension points. This is not an API for workspace scripts or external plugins. */
export function createImageDropHooks() {
  let before: ((context: ImageDropContext) => ImageDropPlan | undefined | Promise<ImageDropPlan | undefined>) | undefined;
  const listeners = new Set<(event: ImageImportEvent) => void>();
  return {
    registerBeforeImageDrop(hook: NonNullable<typeof before>) {
      if (before) throw new Error('Only one image drop policy can be active');
      before = hook;
      return () => { if (before === hook) before = undefined; };
    },
    async beforeImageDrop(context: ImageDropContext, fallback?: ImageDropPlan): Promise<ImageDropPlan | undefined> {
      const hook = before;
      if (!hook) return fallback;
      try {
        const result = await hook(Object.freeze({ ...context }));
        // Paste supplies a default for documents outside a custom rule's scope.
        // A policy change during the request still cancels the import.
        return before === hook ? result ?? fallback : undefined;
      } catch { return undefined; }
    },
    onDidImportImages(listener: (event: ImageImportEvent) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    didImportImages(event: ImageImportEvent) {
      const snapshot = Object.freeze({ ...event, filenames: Object.freeze([...event.filenames]) });
      for (const listener of [...listeners]) {
        try { listener(snapshot); } catch { /* An observer cannot undo or interrupt an import. */ }
      }
    },
  };
}
