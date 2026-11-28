// Whether the server answers with fixture AI responses. The instructor reads
// this from the AI budget; a panelist has no budget to read, so the shell
// asks the public health route instead.
import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import type { ServiceHealthOut } from "../api/types";

export function useServiceMode({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ["service-mode"],
    queryFn: () => api.getPublic<ServiceHealthOut>("/health"),
    enabled,
    staleTime: Infinity,
    retry: false,
  });
}
