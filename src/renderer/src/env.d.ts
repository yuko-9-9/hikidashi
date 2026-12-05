/// <reference types="vite/client" />
import type { Desk } from '../../shared/types';

declare global {
  interface Window { desk: Desk }
}
export {};
