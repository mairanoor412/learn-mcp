// Shared by the migration and seed scripts. Kept apart from migrate.ts so the
// seed script (which the tests also run, inside the Workers runtime) doesn't
// pull in migrate.ts's file-system code.

/** Which .dev.vars line holds the connection string: --db NAME, or DATABASE_URL by default. */
export function connectionVariable(args: string[]): string {
  const i = args.indexOf("--db");
  const name = i >= 0 ? args[i + 1] : "DATABASE_URL";
  if (!name || !/^[A-Z0-9_]+$/.test(name)) throw new Error("--db needs the name of a .dev.vars line, such as STEP05_DATABASE_URL.");
  return name;
}
