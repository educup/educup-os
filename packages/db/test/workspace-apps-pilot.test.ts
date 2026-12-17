import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";

// Disposable provider fixture only. Session variables stand in for verified claims
// set by a trusted gateway. Never expose this connection to an app or its users.
test("leave fixture isolates rows and rechecks live grants on a warm connection", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
 create role app_reader;
 create table team_grants (org text, app text, actor text, team text, primary key(org,app,actor,team));
 create table leave_requests (org text, app text, actor text, team text, days int);
 insert into team_grants values ('one','leave','manager','red');
 insert into leave_requests values
 ('one','leave','person','red',1),('one','leave','other','blue',2),
 ('two','leave','person','red',3),('one','other','person','red',4);
 alter table leave_requests enable row level security;
 alter table team_grants enable row level security;
 grant select on leave_requests,team_grants to app_reader;
 create policy my_grants on team_grants using (
 org=current_setting('pilot.org') and app=current_setting('pilot.app') and actor=current_setting('pilot.actor'));
 create policy my_leave on leave_requests using (
 org=current_setting('pilot.org') and app=current_setting('pilot.app') and
 (actor=current_setting('pilot.actor') or exists(select 1 from team_grants g where g.team=leave_requests.team)));
 set role app_reader;
 set pilot.org='one'; set pilot.app='leave'; set pilot.actor='manager';
 `);
    const rows = async () => (await db.query("select days from leave_requests")).rows;
    expect(await rows()).toEqual([{ days: 1 }]);
    await db.exec("reset role; delete from team_grants; set role app_reader;");
    expect(await rows()).toEqual([]);
    await db.exec("set pilot.actor='person'");
    expect(await rows()).toEqual([{ days: 1 }]);
    await db.exec("set pilot.org='two'");
    expect(await rows()).toEqual([{ days: 3 }]);
    await db.exec("set pilot.actor='guest'");
    expect(await rows()).toEqual([]);
    await expect(db.exec("update leave_requests set days=0")).rejects.toThrow(/permission denied/);
    await db.exec("reset role");
    await expect(
      db.transaction(async (tx) => {
        await tx.exec("alter table leave_requests rename days to duration");
        await tx.query("select days from leave_requests");
      }),
    ).rejects.toThrow(/does not exist/);
    expect((await db.query("select sum(days)::int as total from leave_requests")).rows).toEqual([{ total: 10 }]);
  } finally {
    await db.close();
  }
}, 30000);

test("a lost provisioning reply and replayed operation cannot double charge the synthetic ledger", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
 create table budget(org text primary key, remaining int not null check(remaining>=0));
 insert into budget values ('one',100),('two',50);
 create table receipts(org text, app text, operation text, amount int check(amount>0), primary key(org,app,operation));
 `);
    const charge = (org: string, app: string, operation: string, amount: number) =>
      db.transaction(async (tx) => {
        const args = [org, app, operation, amount];
        const claim = await tx.query(
          "insert into receipts values ($1,$2,$3,$4) on conflict do nothing returning amount",
          args,
        );
        if (!claim.rows.length) {
          const previous = await tx.query(
            "select 1 from receipts where org=$1 and app=$2 and operation=$3 and amount=$4",
            args,
          );
          if (!previous.rows.length) throw Error("changed request");
          return "reconciled";
        }
        const debit = await tx.query(
          "update budget set remaining=remaining-$2 where org=$1 and remaining>=$2 returning remaining",
          [org, amount],
        );
        if (!debit.rows.length) throw Error("budget exceeded");
        return "applied";
      });
    await charge("one", "leave", "create", 65);
    expect(await charge("one", "leave", "create", 65)).toBe("reconciled");
    await expect(charge("one", "leave", "create", 60)).rejects.toThrow("changed request");
    await expect(charge("one", "other", "create", 65)).rejects.toThrow("budget exceeded");
    expect(await Promise.all([charge("two", "leave", "create", 20), charge("two", "leave", "create", 20)])).toEqual([
      "applied",
      "reconciled",
    ]);
    expect((await db.query("select remaining from budget order by org")).rows).toEqual([
      { remaining: 35 },
      { remaining: 30 },
    ]);
    expect((await db.query("select * from receipts")).rows).toHaveLength(2);
  } finally {
    await db.close();
  }
}, 30000);
