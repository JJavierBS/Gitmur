// Loads every bay's registration module: src/bays/<name>/register.ts(x). A folder only needs that
// file to appear in the app; nothing here has to be edited.
import.meta.glob("./*/register.{ts,tsx}", { eager: true });
