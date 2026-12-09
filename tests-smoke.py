from pathlib import Path
import json, sqlite3, re
root=Path(__file__).parent
for f in ['package.json','tsconfig.json','tsconfig.app.json','tsconfig.node.json']:
    json.loads((root/f).read_text())
con=sqlite3.connect(':memory:')
con.execute('PRAGMA foreign_keys=ON')
for f in sorted((root/'drizzle').glob('*.sql')):
    con.executescript(f.read_text())
tables={r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
expected={'users','sessions','wallets','categories','transactions','transfers','budgets','debts','debt_payments','savings_goals','savings_contributions'}
assert expected <= tables, expected-tables
worker=(root/'worker/index.ts').read_text()
for route in ['/api/auth/register','/api/auth/login','/api/transactions/:id','/api/wallets/:id','/api/categories/:id','/api/transfers','/api/budgets/:id','/api/debts/:id','/api/savings/:id','/api/backup','/api/backup/restore','/api/reports/summary','/api/reports/export.xls']:
    assert route in worker, f'Missing route {route}'
app=(root/'src/App.tsx').read_text()
for feature in ['ReportsPanel','CategoryManager','Pulihkan backup','/api/reports/export.xls','/api/backup']:
    assert feature in app, f'Missing UI feature {feature}'
print('PASS: JSON config, SQL migrations, required tables, and route/UI smoke checks.')
print('NOTE: This is a static/database smoke test, not a live Worker/API browser test.')
