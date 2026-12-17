import { useQuery } from "@tanstack/react-query";
import { api } from "../ipc/api";

export const customizationKey = ["customization"] as const;

/** The change to Gitmur in progress and the versions made so far; follows a build as it runs. */
export const useCustomization = () =>
  useQuery({
    queryKey: customizationKey,
    queryFn: api.customization,
    refetchInterval: (q) => (q.state.data?.change?.phase === "building" ? 1500 : false),
  });
