import Database from 'better-sqlite3'
import { TranscriptDatabase } from './transcript-db'

/**
 * Where the words of incognito chats are while they are open: a database in memory with the same tables as the
 * files. A file keeps scraps of what was deleted from it (SQLite moves rows between pages, `secure_delete` or
 * not), so they are never written to one. A crash loses them, which is what an incognito chat is for.
 *
 * The chat's row stays in cove.db, with its neutral name, so that lists and the clean-up at the next start know it.
 */
let memory: Database.Database | undefined
let saved: TranscriptDatabase | undefined

export function memoryDb(): Database.Database {
  if (memory) return memory
  memory = new Database(':memory:')
  memory.pragma('temp_store = MEMORY')
  // Rows of a chat that is gone are refused, as in the file.
  memory.pragma('foreign_keys = ON')
  memory.exec(`
    CREATE TABLE chats (id TEXT PRIMARY KEY, data TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE chat_events (
      chatId TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (chatId, seq)
    );
    CREATE TABLE queued_sends (
      id TEXT PRIMARY KEY, chatId TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      text TEXT NOT NULL, createdAt INTEGER NOT NULL
    );
    CREATE TABLE drafts (
      chatId TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
      text TEXT NOT NULL, updatedAt INTEGER NOT NULL
    );
  `)
  return memory
}

/** The saved conversations of incognito chats: the same code as the file's, on the memory. */
export function memoryTranscripts(): TranscriptDatabase {
  return (saved ??= new TranscriptDatabase(memoryDb()))
}

export function openInMemory(chatId: string): void {
  memoryDb().prepare('INSERT OR IGNORE INTO chats (id) VALUES (?)').run(chatId)
}

export function dropFromMemory(chatId: string): void {
  if (!memory) return
  memory.prepare('DELETE FROM chats WHERE id = ?').run(chatId)
  saved?.forget(chatId)
}
