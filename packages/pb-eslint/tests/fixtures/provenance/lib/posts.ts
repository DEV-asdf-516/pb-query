// A local bundle that re-exports createContext of pb-query/jsvm next to its own repository.
import { createContext, type JsvmContext } from "pb-query/jsvm";

export { createContext };

export const repository = {
  save(ctx: JsvmContext, data: Record<string, unknown>): void {
    void ctx;
    void data;
  },
};
