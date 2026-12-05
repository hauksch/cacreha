import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

declare module "fastify" {
  interface FastifyRequest {
    user?: User;
    sessionId?: string;
  }
}

/** Requests carry the authenticated user after the auth hook ran. */
export type AuthedRequest = FastifyRequest;

import { type Role, roleAtLeast, type User } from "../auth.ts";
import type { WorkItem } from "../item-service.ts";
import type { AppServices } from "../services.ts";

export function canSeeItem(item: WorkItem, user: User): boolean {
  return !(
    user.role === "clerk" &&
    item.assigned_user_id !== null &&
    item.assigned_user_id !== user.id
  );
}

export function itemJson(item: WorkItem) {
  return { ...item };
}

export interface RouteGuards {
  requireUser: (
    minimum?: Exclude<Role, "system">,
  ) => (request: AuthedRequest, reply: FastifyReply) => Promise<void>;
  requireAssigned: () => (request: AuthedRequest, reply: FastifyReply) => Promise<void>;
  /** 404/403 guard for routes with an `:id` param — clerk visibility. */
  requireCanSee: () => (request: AuthedRequest, reply: FastifyReply) => Promise<void>;
}

export function makeGuards(services: AppServices): RouteGuards {
  const requireUser =
    (minimum?: Exclude<Role, "system">) =>
    async (request: AuthedRequest, reply: FastifyReply): Promise<void> => {
      if (!request.user) {
        reply.code(401).send({ error: "not authenticated" });
        return;
      }
      if (minimum && request.user.role !== "system" && !roleAtLeast(request.user.role, minimum)) {
        reply.code(403).send({ error: `requires role ${minimum}` });
      }
    };

  const requireAssigned =
    () =>
    async (request: AuthedRequest, reply: FastifyReply): Promise<void> => {
      const user = request.user;
      if (!user) {
        reply.code(401).send({ error: "not authenticated" });
        return;
      }
      if (["teamleader", "admin"].includes(user.role)) return;
      const itemId = (request.params as { id?: string }).id;
      const item = itemId ? services.items.getItem(itemId) : undefined;
      if (item?.assigned_user_id !== user.id) {
        reply.code(403).send({ error: "item is not assigned to you" });
      }
    };

  const requireCanSee =
    () =>
    async (request: AuthedRequest, reply: FastifyReply): Promise<void> => {
      const user = request.user;
      if (!user) {
        reply.code(401).send({ error: "not authenticated" });
        return;
      }
      const itemId = (request.params as { id?: string }).id;
      const item = itemId ? services.items.getItem(itemId) : undefined;
      if (!item) {
        reply.code(404).send({ error: "not found" });
        return;
      }
      if (!canSeeItem(item, user)) {
        reply.code(403).send({ error: "item is assigned to someone else" });
      }
    };

  return { requireUser, requireAssigned, requireCanSee };
}

export type RouteRegistrar = (app: FastifyInstance) => void;

export interface RouteContext {
  services: AppServices;
  guards: RouteGuards;
}
