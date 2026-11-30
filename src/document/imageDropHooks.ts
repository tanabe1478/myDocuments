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
  numbering?: 'dash';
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
    async beforeImageDrop(context: ImageDropContext): Promise<ImageDropPlan | undefined> {
      const hook = before;
      try {
        const result = await hook?.(Object.freeze({ ...context }));
        return before === hook ? result : undefined;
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
