import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import journal from "../migrations/meta/_journal.json";
import { migrateInSteps, migrationsFolder, PGLITE_EXTENSIONS } from "../src";

test("installing drafts after the catalog preserves existing links and history", async () => {
  const catalog = journal.entries.findIndex((e) => e.tag.endsWith("_workspace_apps"));
  const projects = journal.entries.findIndex((e) => e.tag.endsWith("_app_projects"));
  expect(catalog).toBeGreaterThan(0);
  expect(projects).toBeGreaterThan(catalog);
  const pg = new PGlite({ extensions: PGLITE_EXTENSIONS });
  try {
    const db = drizzle(pg);
    await migrateInSteps(db, migrationsFolder, catalog);
    const org = crypto.randomUUID();
    const app = crypto.randomUUID();
    await pg.query("insert into organizations(id,name) values ($1,'Fixture')", [org]);
    await migrateInSteps(db, migrationsFolder, catalog + 1);
    await pg.query(
      "insert into workspace_apps(org_id,id,owner_id,name,category,url,audience) values ($1,$2,'owner','Leave','Time','https://example.com','workspace')",
      [org, app],
    );
    await pg.query("insert into workspace_app_events(org_id,app_id,actor_id,action) values ($1,$2,'owner','linked')", [
      org,
      app,
    ]);
    await migrateInSteps(db, migrationsFolder, projects + 1);
    await migrateInSteps(db, migrationsFolder, projects + 1);
    expect(
      (
        await pg.query(
          "select name,action from workspace_apps a join workspace_app_events e on a.org_id=e.org_id and a.id=e.app_id where a.org_id=$1 and a.id=$2",
          [org, app],
        )
      ).rows,
    ).toEqual([{ name: "Leave", action: "linked" }]);
    await pg.query(
      "insert into app_projects(org_id,id,owner_id,name,template) values ($1,$2,'owner','Leave','website')",
      [org, app],
    );
    await pg.query("insert into app_drafts(org_id,project_id,user_id,content) values ($1,$2,'owner','saved')", [
      org,
      app,
    ]);
    const releases = journal.entries.findIndex((e) => e.tag.endsWith("_app_releases"));
    expect(releases).toBeGreaterThan(projects);
    await migrateInSteps(db, migrationsFolder, releases + 1);
    expect((await pg.query("select content from app_drafts")).rows).toEqual([{ content: "saved" }]);
    expect((await pg.query("select * from app_releases")).rows).toEqual([]);
  } finally {
    await pg.close();
  }
}, 180000);
