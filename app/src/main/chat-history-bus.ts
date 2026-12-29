import { EventEmitter } from 'node:events'

/** 'changed' (chatId): a chat's pins or its "Until done" are not what a phone last heard. */
export const chatHistoryBus = new EventEmitter()
