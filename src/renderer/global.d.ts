import type React from 'react';
import type { ShellApi } from '../shared/types';

declare global {
  interface Window {
    shellApi: ShellApi;
  }

  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        partition?: string;
        src?: string;
        allowpopups?: boolean | string;
        webpreferences?: string;
      };
    }
  }
}

export {};
