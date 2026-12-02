"""One-off generator: MySQL / MariaDB DDL from the SQLAlchemy models of the Python backend.
    cd backend && .venv/bin/python ../server/tools/gen_schema.py > ../server/db/schema.sql
Rules: String -> VARCHAR(191) when part of a key / index, else VARCHAR(255); free-text names -> TEXT;
Float -> DOUBLE; Boolean -> TINYINT(1); JSON -> JSON; DateTime -> DATETIME; scalar Python defaults
become column DEFAULTs so the Node code can omit them on insert. Works on MySQL 8 and MariaDB 10.6+."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "backend"))
import models  # noqa: E402,F401
from database import Base  # noqa: E402
from sqlalchemy import Boolean, DateTime, Float, Integer, JSON, String, Text  # noqa: E402

FREE_TEXT = {"body", "detail", "description", "reason", "note", "message", "admin_note", "failure_reason", "cancel_reason",
             "upi_note", "tagline", "keywords", "old_value", "new_value", "requested_by", "processed_by", "help"}


# indexes the Python migrations create by hand (migrate.py, migrations/cr11.py): (table, name, columns, unique)
EXTRA_INDEXES = [
    ("orders", "ux_orders_order_no", ["order_no"], True), ("orders", "ux_orders_idem", ["idempotency_key"], True),
    ("merchants", "ux_merchants_short_code", ["short_code"], True), ("products", "ux_products_master", ["merchant_id", "master_id"], True),
    ("users", "ix_users_role_merchant", ["role", "merchant_id"], False), ("products", "ix_products_merchant_cat", ["merchant_id", "category"], False),
    ("products", "ix_products_brand", ["brand"], False), ("products", "ix_products_name", ["name"], False),
    ("orders", "ix_orders_placed_at", ["placed_at"], False), ("orders", "ix_orders_archived_placed", ["archived", "placed_at"], False),
    ("orders", "ix_orders_merchant_archived", ["merchant_id", "archived"], False), ("orders", "ix_orders_customer_email", ["customer_email"], False),
]


def keyed(table, col):
    if col.primary_key or col.unique or col.index:
        return True
    if any(t == table.name and col.name in cols for t, _, cols, _ in EXTRA_INDEXES):
        return True
    for c in table.constraints:
        if col.name in getattr(c, "columns", {}) and c.__class__.__name__ in ("UniqueConstraint", "ForeignKeyConstraint"):
            return True
    for ix in table.indexes:
        if col.name in ix.columns:
            return True
    return False


def sqltype(table, col):
    t = col.type
    if isinstance(t, Boolean):
        return "TINYINT(1)"
    if isinstance(t, Integer):
        return "INT"
    if isinstance(t, Float):
        return "DOUBLE"
    if isinstance(t, DateTime):
        return "DATETIME"
    if isinstance(t, JSON):
        return "JSON"
    if isinstance(t, Text):
        return "MEDIUMTEXT"
    if isinstance(t, String):
        if keyed(table, col):
            return "VARCHAR(191)"
        if col.name in FREE_TEXT:
            return "TEXT"
        return "VARCHAR(255)"
    raise ValueError("type %r" % t)


def default(col, typ):
    d = col.default
    if col.server_default is not None and "CURRENT_TIMESTAMP" in str(col.server_default.arg).upper():
        return " DEFAULT CURRENT_TIMESTAMP"
    if d is None or not getattr(d, "is_scalar", False):
        return ""
    v = d.arg
    if isinstance(v, bool):
        return " DEFAULT %d" % int(v)
    if isinstance(v, (int, float)):
        return " DEFAULT %s" % v
    if isinstance(v, str):
        lit = "'%s'" % v.replace("'", "''")
        return " DEFAULT (%s)" % lit if typ in ("TEXT", "MEDIUMTEXT") else " DEFAULT %s" % lit
    return ""


out = ["-- Vaasal MySQL / MariaDB schema (generated from backend/models.py by server/tools/gen_schema.py)",
       "SET NAMES utf8mb4;", ""]
for t in Base.metadata.sorted_tables:
    lines = []
    for c in t.columns:
        typ = sqltype(t, c)
        auto = " AUTO_INCREMENT" if c.primary_key and isinstance(c.type, Integer) and len(t.primary_key.columns) == 1 else ""
        null = " NOT NULL" if (not c.nullable or c.primary_key) else " NULL"
        if typ == "DATETIME" and c.server_default is not None:
            lines.append("  `%s` DATETIME NULL DEFAULT CURRENT_TIMESTAMP" % c.name)
            continue
        lines.append("  `%s` %s%s%s%s" % (c.name, typ, null, auto, default(c, typ) if not auto else ""))
    lines.append("  PRIMARY KEY (%s)" % ", ".join("`%s`" % c.name for c in t.primary_key.columns))
    for c in t.constraints:
        if c.__class__.__name__ == "UniqueConstraint":
            lines.append("  UNIQUE KEY `%s` (%s)" % (c.name or "ux_%s_%s" % (t.name, "_".join(x.name for x in c.columns)),
                                                     ", ".join("`%s`" % x.name for x in c.columns)))
        if c.__class__.__name__ == "CheckConstraint":
            lines.append("  CONSTRAINT `%s` CHECK (%s)" % (c.name, c.sqltext))
    for c in t.columns:
        if c.unique and not c.primary_key:
            lines.append("  UNIQUE KEY `ux_%s_%s` (`%s`)" % (t.name, c.name, c.name))
        elif c.index and not c.primary_key:
            lines.append("  KEY `ix_%s_%s` (`%s`)" % (t.name, c.name, c.name))
    for ix in t.indexes:
        if ix.name and not any(ix.name.endswith(c.name) and ix.name.startswith("ix_" + t.name) for c in ix.columns if len(ix.columns) == 1):
            lines.append("  %sKEY `%s` (%s)" % ("UNIQUE " if ix.unique else "", ix.name, ", ".join("`%s`" % c.name for c in ix.columns)))
    have = {l.split("`")[1] for l in lines if "KEY `" in l}
    for tn, name, cols, uq in EXTRA_INDEXES:
        if tn == t.name and name not in have:
            lines.append("  %sKEY `%s` (%s)" % ("UNIQUE " if uq else "", name, ", ".join("`%s`" % c for c in cols)))
    seen_names, seen_cols, dedup = set(), set(), []
    for l in lines:
        if "KEY `" in l and not l.strip().startswith("PRIMARY"):
            name = l.split("`")[1]
            cols = l[l.index("("):]
            uq = "UNIQUE" in l
            if name in seen_names or (uq, cols) in seen_cols:
                continue
            seen_names.add(name); seen_cols.add((uq, cols))
        dedup.append(l)
    lines = dedup
    out.append("CREATE TABLE IF NOT EXISTS `%s` (\n%s\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;\n" % (t.name, ",\n".join(lines)))
if "--meta" not in sys.argv:
    print("\n".join(out))


# column-type map for the Node row normaliser:  python gen_schema.py --meta > src/db/meta.json
if "--meta" in sys.argv:
    import json as _json
    meta = {}
    for t in Base.metadata.sorted_tables:
        cols = {}
        for c in t.columns:
            ty = c.type
            cols[c.name] = ("bool" if isinstance(ty, Boolean) else "int" if isinstance(ty, Integer) else "float" if isinstance(ty, Float)
                            else "json" if isinstance(ty, JSON) else "datetime" if isinstance(ty, DateTime) else "str")
        meta[t.name] = {"pk": [c.name for c in t.primary_key.columns], "cols": cols}
    sys.stdout.seek(0) if False else None
    print("@@META@@" + _json.dumps(meta, indent=1))
