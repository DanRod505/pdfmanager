export type OptionType = 'select' | 'segmented' | 'number' | 'text' | 'password' | 'checkbox' | 'range' | 'color' | 'info';

export interface OptionDef {
  key: string;
  label: string;
  type: OptionType;
  default?: any;
  options?: { value: any; label: string; hint?: string }[];
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  hint?: string;
  placeholder?: string;
  /** exibe a opção somente quando a condição é verdadeira */
  when?: (o: Record<string, any>) => boolean;
  /** opção obrigatória (texto/senha) */
  required?: boolean;
}

export interface InputItem {
  id: string;
  file: File;
  name: string;
  size: number;
  kind: 'pdf' | 'image';
  pages: number | null;
  encrypted: boolean;
  needsPassword: boolean;
  password: string;
  signatures: number;
  damaged: boolean;
  status: 'loading' | 'ready' | 'processing' | 'done' | 'error';
  progress: number;
  message: string;
  error: string;
}

export interface Output {
  id: string;
  name: string;
  blob: Blob;
  note?: string;
  sourceSize?: number;
}

export interface RunCtx {
  password?: string;
  progress: (value: number, label?: string) => void;
  item?: InputItem;
}

export interface TransformResult {
  bytes: Uint8Array;
  note?: string;
}

export type Category = 'organizar' | 'otimizar' | 'converter' | 'editar' | 'seguranca' | 'fluxo';

export interface ToolDef {
  id: string;
  title: string;
  short: string;
  description: string;
  category: Category;
  icon: string;
  accent: string;
  accept: 'pdf' | 'image';
  minFiles?: number;
  featured?: boolean;
  options: OptionDef[];
  /** 'each' processa cada arquivo separadamente; 'all' gera um resultado a partir de todos */
  mode: 'each' | 'all' | ((o: Record<string, any>) => 'each' | 'all');
  suffix: string;
  concurrency?: number;
  /** pode ser usado como etapa no Fluxo em lote */
  chainable?: boolean;
  custom?: 'organize' | 'workflow';
  actionLabel: string;
  transform?: (bytes: Uint8Array, o: Record<string, any>, ctx: RunCtx) => Promise<TransformResult>;
  each?: (item: InputItem, o: Record<string, any>, ctx: RunCtx) => Promise<{ name: string; blob: Blob; note?: string }[]>;
  all?: (items: InputItem[], o: Record<string, any>, ctx: RunCtx) => Promise<{ name: string; blob: Blob; note?: string }[]>;
  /** validação antes de processar: devolve mensagem de erro */
  validate?: (o: Record<string, any>, items: InputItem[]) => string | null;
}
