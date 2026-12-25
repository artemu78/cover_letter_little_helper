export interface Turn {
  operationId: string;
  expectedRevision: number;
  action: "answer" | "retry";
  text: string;
  retryOf?: string;
}

export interface Message {
  role: "applicant" | "assistant";
  text: string;
}

export interface Chat {
  revision: number;
  messages: Message[];
  calls: number;
  expires: number;
  active?: string;
}

export interface Event {
  chatId: string;
  operationId: string;
  sequence: number;
  type: "progress" | "delta" | "usage" | "done" | "error";
  text?: string;
  tokens?: number;
  uncertain?: boolean;
}

export interface Status extends Chat {
  attempt: string;
  events: Event[];
  turn: Turn;
}

export const chatsPath = "/v1/chats/";
export const chatRoute = /^\/v1\/chats\/([a-zA-Z0-9_-]{1,64})\/(turns|operations\/([a-zA-Z0-9_-]{1,64}))$/;
export const operationPath = (chatId: string, operationId: string) =>
  chatsPath + chatId + "/operations/" + operationId;
