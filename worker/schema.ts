import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
export const users = sqliteTable("users", {
  id: text("id").primaryKey(), email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(), name: text("name").notNull(),
  createdAt: text("created_at").notNull().default("CURRENT_TIMESTAMP")
});
export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(), userId: text("user_id").notNull().references(() => users.id, {onDelete:"cascade"}),
  expiresAt: text("expires_at").notNull(), createdAt: text("created_at").notNull().default("CURRENT_TIMESTAMP")
}, t => [index("sessions_user_idx").on(t.userId)]);
export const wallets = sqliteTable("wallets", {
  id: text("id").primaryKey(), userId: text("user_id").notNull().references(() => users.id, {onDelete:"cascade"}),
  name: text("name").notNull(), type: text("type").notNull().default("cash"),
  openingBalance: integer("opening_balance").notNull().default(0), createdAt: text("created_at").notNull().default("CURRENT_TIMESTAMP")
});
export const categories = sqliteTable("categories", {
  id: text("id").primaryKey(), userId: text("user_id").references(() => users.id, {onDelete:"cascade"}),
  name: text("name").notNull(), type: text("type").notNull(), createdAt: text("created_at").notNull().default("CURRENT_TIMESTAMP")
});
export const transactions = sqliteTable("transactions", {
  id: text("id").primaryKey(), userId: text("user_id").notNull().references(() => users.id, {onDelete:"cascade"}),
  walletId: text("wallet_id").notNull().references(() => wallets.id), categoryId: text("category_id").references(() => categories.id),
  type: text("type").notNull(), amount: integer("amount").notNull(), note: text("note"),
  occurredAt: text("occurred_at").notNull(), createdAt: text("created_at").notNull().default("CURRENT_TIMESTAMP")
}, t => [index("transactions_user_date_idx").on(t.userId, t.occurredAt)]);
export const transfers = sqliteTable("transfers", {
  id: text("id").primaryKey(), userId: text("user_id").notNull().references(() => users.id, {onDelete:"cascade"}),
  fromWalletId: text("from_wallet_id").notNull().references(() => wallets.id),
  toWalletId: text("to_wallet_id").notNull().references(() => wallets.id),
  amount: integer("amount").notNull(), note: text("note"), occurredAt: text("occurred_at").notNull()
});
export const budgets = sqliteTable("budgets", {
  id: text("id").primaryKey(), userId: text("user_id").notNull().references(() => users.id, {onDelete:"cascade"}),
  categoryId: text("category_id").references(() => categories.id), month: text("month").notNull(), amount: integer("amount").notNull()
});
export const debts = sqliteTable("debts", {
  id: text("id").primaryKey(), userId: text("user_id").notNull().references(() => users.id, {onDelete:"cascade"}),
  person: text("person").notNull(), type: text("type").notNull(), amount: integer("amount").notNull(),
  paidAmount: integer("paid_amount").notNull().default(0), dueDate: text("due_date"), note: text("note")
});
export const savingsGoals = sqliteTable("savings_goals", {
  id: text("id").primaryKey(), userId: text("user_id").notNull().references(() => users.id, {onDelete:"cascade"}),
  name: text("name").notNull(), targetAmount: integer("target_amount").notNull(),
  savedAmount: integer("saved_amount").notNull().default(0), targetDate: text("target_date")
});