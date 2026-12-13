import { useEffect } from 'react';
import { APP_NAME } from '@app/shared';

/** “Jana Berger · Rekindly”; just the app name without a title. */
export const documentTitle = (title?: string | null) =>
  title?.trim() ? `${title.trim()} · ${APP_NAME}` : APP_NAME;

/** Names the page in the browser tab, history and bookmarks. */
export function useDocumentTitle(title: string | null | undefined) {
  useEffect(() => {
    const value = documentTitle(title);
    document.title = value;
    return () => {
      // During navigation the next page may already have set its own title.
      if (document.title === value) document.title = APP_NAME;
    };
  }, [title]);
}
