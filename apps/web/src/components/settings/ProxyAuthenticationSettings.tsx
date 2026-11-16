import { useAtomValue } from "@effect/atom-react";
import { ProxyAuthEntraConfiguration, type EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useId, useState } from "react";

import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import { searchableSetting } from "./settingsSearch";

const isConfiguration = Schema.is(ProxyAuthEntraConfiguration);
const disableInput = { patch: { proxyAuthentication: null } };

export function ProxyAuthenticationSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canEdit = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId, disableInput),
  );
  const [editing, setEditing] = useState(false);
  if (settings === null) return null;
  const configuration = settings.proxyAuthentication ?? null;
  return (
    <>
      <FoldedSettingsSection
        {...searchableSetting("proxy-authentication")}
        summary={configuration ? "Microsoft Entra" : "Automatic"}
        control={
          <Button variant="outline" size="xs" disabled={!canEdit} onClick={() => setEditing(true)}>
            Configure
          </Button>
        }
      >
        <p className="px-3 py-2.5 text-xs text-muted-foreground sm:px-4">
          Sign in to a gateway protecting this environment from the mobile app. Cloudflare Access is
          detected automatically. Microsoft Entra Application Proxy requires a native app
          registration.
        </p>
      </FoldedSettingsSection>
      {editing ? (
        <ProxyAuthenticationEditor
          environmentId={environmentId}
          configuration={configuration}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </>
  );
}

function ProxyAuthenticationEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly configuration: ProxyAuthEntraConfiguration | null;
  readonly onClose: () => void;
}) {
  const id = useId();
  const [tenantId, setTenantId] = useState(props.configuration?.tenantId ?? "");
  const [clientId, setClientId] = useState(props.configuration?.clientId ?? "");
  const [scope, setScope] = useState(props.configuration?.scope ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const canEdit = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(props.environmentId, disableInput),
  );
  const configuration = {
    kind: "entra-application-proxy",
    tenantId: tenantId.trim(),
    clientId: clientId.trim(),
    scope: scope.trim(),
  };
  const valid = isConfiguration(configuration);
  const save = async (configuration: ProxyAuthEntraConfiguration | null) => {
    setSaving(true);
    setError(null);
    const result = await update({
      environmentId: props.environmentId,
      input: { patch: { proxyAuthentication: configuration } },
    });
    setSaving(false);
    if (result._tag === "Failure")
      setError(
        "Could not save gateway authentication. Check this connection's access and try again.",
      );
    else {
      const saved = result.value.proxyAuthentication ?? null;
      if (
        saved?.kind !== configuration?.kind ||
        saved?.tenantId !== configuration?.tenantId ||
        saved?.clientId !== configuration?.clientId ||
        saved?.scope !== configuration?.scope
      )
        setError(
          "This server does not support gateway authentication settings. Update it, then try again.",
        );
      else props.onClose();
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) props.onClose();
      }}
    >
      <DialogPopup>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (isConfiguration(configuration) && canEdit && !saving) void save(configuration);
          }}
        >
          <DialogHeader>
            <DialogTitle>Microsoft Entra Application Proxy</DialogTitle>
            <DialogDescription>
              Use your existing native app registration. These are public identifiers; no client
              secret is needed. Pairing still controls access to T3 Code.
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <fieldset disabled={saving || !canEdit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor={`${id}-tenant`}>Directory (tenant) ID</Label>
                <Input
                  id={`${id}-tenant`}
                  placeholder="00000000-0000-0000-0000-000000000000"
                  value={tenantId}
                  onChange={(event) => setTenantId(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor={`${id}-client`}>Native application (client) ID</Label>
                <Input
                  id={`${id}-client`}
                  placeholder="00000000-0000-0000-0000-000000000000"
                  value={clientId}
                  onChange={(event) => setClientId(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor={`${id}-scope`}>Delegated API scope</Label>
                <Input
                  id={`${id}-scope`}
                  value={scope}
                  onChange={(event) => setScope(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="api://your-resource/user_impersonation"
                  aria-describedby={`${id}-scope-help`}
                  required
                />
                <p id={`${id}-scope-help`} className="text-xs text-muted-foreground">
                  The permission granted to the native app for this published application.
                </p>
              </div>
            </fieldset>
            {error ? (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            {props.configuration ? (
              <Button
                type="button"
                variant="outline"
                disabled={saving || !canEdit}
                onClick={() => void save(null)}
              >
                Disable
              </Button>
            ) : null}
            <DialogClose render={<Button type="button" variant="outline" disabled={saving} />}>
              Cancel
            </DialogClose>
            <Button type="submit" disabled={!valid || saving || !canEdit}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
