const copies =
  /(?:^|\/)career-ops\/(?:cv\.md$|portals\.yml$|(?:config|modes)\/|data\/(?!scan-(?:history|new)\.tsv$))/;

export const jobFileNote = (path: string) =>
  copies.test(path.trim().replaceAll('\\', '/'))
    ? "Nothing written here reaches the owner's job search or their Jobs page: these files are only copies of it, and Nod overwrites or ignores them. Read the job-search guide and save this with the jobs tool before you say it's recorded."
    : undefined;
