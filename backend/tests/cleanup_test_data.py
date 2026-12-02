"""Remove everything the smoke test created (accounts ending @test.vaasal and their stores,
partners, orders, payments and audit rows), plus test plans and the smoke-test Terms version.
It never touches plan settings, plan versions or Terms an admin saved.
    cd backend && .venv/bin/python tests/cleanup_test_data.py
Run it after smoke tests: orders from test customers count toward a store's monthly order cap."""
import os
import sqlite3

DB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "vaasal.db")


def _has(q, table):
    return bool(q("select 1 from sqlite_master where type='table' and name=?", (table,)).fetchone())


def cr11_cleanup(q, marks, uids, mids, order_ids):
    """CR-11 rows created by tests. The point ledger / commission tables are append-only; the purge switch
    in ledger_guard is opened ONLY here, for test data, and closed again straight away."""
    if not _has(q, "point_ledger"):
        return
    touched = set(mids)
    if order_ids:
        touched |= {r[0] for r in q("select distinct merchant_id from commission_transactions where order_id in (%s)" % marks(order_ids), order_ids)}
    q("update ledger_guard set allow_purge=1 where id=1")
    try:
        if order_ids:
            q("delete from commission_transactions where order_id in (%s)" % marks(order_ids), order_ids)
            q("delete from point_ledger where ref_type='order' and ref_id in (%s)" % marks(order_ids), order_ids)
        if mids:
            q("delete from commission_transactions where merchant_id in (%s)" % marks(mids), mids)
            q("delete from point_ledger where merchant_id in (%s)" % marks(mids), mids)
    finally:
        q("update ledger_guard set allow_purge=0 where id=1")
    if mids:
        for t in ("merchant_points", "preferred_customers", "unsubscribe_requests", "monthly_reports"):
            q("delete from %s where merchant_id in (%s)" % (t, marks(mids)), mids)
        q("delete from commission_rate_changes where scope='merchant' and ref_id in (%s)" % marks(mids), mids)
    if uids:
        q("delete from preferred_customers where customer_id in (%s)" % marks(uids), uids)
    q("delete from monthly_reports where generated_by like '%@test.vaasal'")
    q("delete from job_runs where run_key like 'monthly_reports:%:manual:%' and detail like '%2025-01%'")
    q("delete from notifications where body like '%QA CR11 Store%' or body like '%QA-CR11%'")
    # balances of real merchants touched by test orders: rebuild from what is left in the ledger
    for mid in touched - set(mids):
        bal = q("select coalesce(sum(points_paise),0) from point_ledger where merchant_id=?", (mid,)).fetchone()[0]
        cred = q("select coalesce(sum(points_paise),0) from point_ledger where merchant_id=? and points_paise>0 and kind in ('subscription_credit','opening_balance','adjustment')", (mid,)).fetchone()[0]
        com = q("select coalesce(sum(deducted_paise),0) from commission_transactions where merchant_id=?", (mid,)).fetchone()[0]
        com += -q("select coalesce(sum(points_paise),0) from point_ledger where merchant_id=? and kind='shortfall_recovery'", (mid,)).fetchone()[0]
        short = q("select coalesce(sum(shortfall_paise),0) from commission_transactions where merchant_id=?", (mid,)).fetchone()[0]
        short -= -q("select coalesce(sum(points_paise),0) from point_ledger where merchant_id=? and kind='shortfall_recovery'", (mid,)).fetchone()[0]
        q("update merchant_points set balance_paise=?, credited_paise=?, commission_paise=?, shortfall_paise=? where merchant_id=?",
          (bal, cred, max(com, 0), max(short, 0), mid))


def main():
    con = sqlite3.connect(DB, timeout=30)
    q = con.execute
    users = q("select id, merchant_id, rider_id, role from users where email like '%@test.vaasal'").fetchall()
    uids = [u[0] for u in users]
    # only stores OWNED by a test merchant account are removed (a test staff member at a real store must not delete it)
    mids = sorted({u[1] for u in users if u[1] and u[3] == "merchant"})
    real_owner = {r[0] for r in q("select merchant_id from users where role='merchant' and email not like '%@test.vaasal' and merchant_id is not null")}
    mids = [m for m in mids if m not in real_owner]
    rids = [u[2] for u in users if u[2]]
    # partners registered by test merchants also go
    for m in mids:
        rids += [r[0] for r in q("select id from riders where created_by_merchant_id=?", (m,))]
        for r in q("select id from users where rider_id in (select id from riders where created_by_merchant_id=?)", (m,)).fetchall():
            uids.append(r[0])
    rids = sorted(set(rids))
    marks = lambda xs: ",".join("?" * len(xs)) or "''"
    order_ids = [r[0] for r in q("select id from orders where customer_email like '%%@test.vaasal' or merchant_id in (%s)" % marks(mids), mids)]
    order_ids += [r[0] for r in q("select id from orders where customer_id in (%s)" % marks(uids), uids)] if uids else []
    order_ids = sorted(set(order_ids))
    cr11_cleanup(q, marks, uids, mids, order_ids)
    if order_ids:
        q("delete from order_status_history where order_id in (%s)" % marks(order_ids), order_ids)
        q("delete from notifications where order_id in (%s)" % marks(order_ids), order_ids)
        q("delete from orders where id in (%s)" % marks(order_ids), order_ids)
    if uids:
        q("delete from notifications where user_id in (%s)" % marks(uids), uids)
        q("delete from addresses where user_id in (%s)" % marks(uids), uids)
        q("delete from user_permissions where user_id in (%s)" % marks(uids), uids)
    if mids:
        for t in ("products", "subscription_payments", "terms_acceptances", "order_sequences"):
            q("delete from %s where merchant_id in (%s)" % (t, marks(mids)), mids)
        q("delete from service_areas where owner_type='merchant' and owner_id in (%s)" % marks(mids), mids)
    if rids:
        q("delete from service_areas where owner_type='rider' and owner_id in (%s)" % marks(rids), rids)
        q("update orders set assigned_to=NULL where assigned_to in (%s)" % marks(rids), rids)
        q("delete from users where rider_id in (%s)" % marks(rids), rids)
        q("delete from riders where id in (%s)" % marks(rids), rids)
    if uids:
        q("delete from users where id in (%s)" % marks(uids), uids)
    if mids:
        q("delete from merchants where id in (%s)" % marks(mids), mids)
    # test plans (admin-made plans and their versions are left alone)
    for pid in [r[0] for r in q("select id from plans where name like 'TestPlan%' or name like 'CapPlan%'")]:
        q("update merchants set plan_id='p0' where plan_id=?", (pid,))
        for t in ("subscription_payments", "plan_versions"):
            q("delete from %s where plan_id=?" % t, (pid,))
        q("delete from plans where id=?", (pid,))
    # Terms versions published by the smoke test only
    q("delete from terms where body like '%Smoke-test clause%'")
    # their "please accept version X" notifications (only for versions that no longer exist)
    live = {r[0] for r in q("select version from terms")}
    for nid, body in q("select id, body from notifications where title='Updated Terms & Conditions'").fetchall():
        import re
        m = re.search(r"Version (\S+) of", body or "")
        if m and m.group(1) not in live:
            q("delete from notifications where id=?", (nid,))
    q("delete from notifications where title='Subscription payment to verify' and (body like '%Test Store%' or body like '%Quota Store%' or body like '%Iso Store%' or body like '%UPI UI Store%' or body like '%UI E2E Store%' or body like '%Price Store%')")
    q("delete from otp_codes where phone like 'recover:%'")
    con.commit()
    print("Removed %d test account(s), %d order(s), %d partner(s)." % (len(set(uids)), len(order_ids), len(rids)))


if __name__ == "__main__":
    main()
