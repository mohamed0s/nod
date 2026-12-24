export type TelegramPost = { id: number; date: string | null; text: string; links: string[] };

export interface TelegramChannels {
  read(channel: string, options: { before?: number; signal: AbortSignal }): Promise<TelegramPost[]>;
}

export interface JobTexts {
  reads(url: string): boolean;
  read(
    urls: string[],
    signal: AbortSignal,
  ): Promise<{ texts: Map<string, string>; gone: Set<string>; problems: string[] }>;
}

export type MappedJob = {
  url: string;
  title: string;
  company: string;
  location: string;
  postedAt: string | null;
};

export interface JobMap {
  search(input: {
    queries: string[];
    countries: string[];
    since: Date;
    signal: AbortSignal;
  }): Promise<{ jobs: MappedJob[]; more: boolean; problem?: string }>;
}
