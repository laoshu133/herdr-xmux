// Read tracking refs locally. Network operations run only from the action bar.
const HEADS = "refs/heads/";
const targetName = (remote, ref) => remote + "/" + ref.slice(HEADS.length);

export async function readRemoteState(git, branch) {
  if (!branch || branch === "(detached)") return null;
  const ref = HEADS + branch;
  const [info, configured] = await Promise.all([
    git(["for-each-ref",
      "--format=%(refname)%00%(objectname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)%00%(push:remotename)%00%(push:remoteref)%00%(push)",
      "--", ref]),
    git(["remote"]),
  ]);
  if (info.code !== 0 || configured.code !== 0) return null;
  const [head, oid, upstreamRemote, upstreamRef, upstreamTracking, pushRemote, pushRef, tracking] =
    info.stdout.trimEnd().split("\0");
  if (head !== ref) return null;
  const remotes = configured.stdout.trim().split("\n").filter(Boolean);
  const upstream = upstreamRef?.startsWith(HEADS) && remotes.includes(upstreamRemote)
    ? { remote: upstreamRemote, ref: upstreamRef }
    : null;
  // The push ref atom is filled for configured refspecs. Git's default branch
  // mapping is reflected in the local tracking ref instead.
  const defaultRef = upstream?.remote === pushRemote && upstreamTracking === tracking ? upstream.ref : ref;
  const destination = pushRef || (tracking ? defaultRef : "");
  const push = destination.startsWith(HEADS) && remotes.includes(pushRemote)
    ? { remote: pushRemote, ref: destination, tracking }
    : null;
  return { ref, oid, remotes, upstream, hasUpstream: Boolean(upstreamRemote), push };
}

export async function remoteAction(git, state, status) {
  if (!state || state.oid !== status.oid) return null;
  const { ahead, behind, upstream } = status;
  const pull = state.upstream;
  const push = state.push;
  if (pull && ahead && behind)
    return { label: `↑${ahead} ↓${behind}`, tip: `Diverged from ${upstream}. Reconcile the branches in the terminal.` };
  if (pull && behind)
    return { kind: "pull", label: `Pull ↓${behind}`, tip: `Fast-forward from ${targetName(pull.remote, pull.ref)}` };

  if (!state.hasUpstream && state.remotes.length)
    return { kind: "publish", label: "Publish…", tip: "Choose a remote and set the upstream branch" };
  if (!push) return null;
  const name = targetName(push.remote, push.ref);
  if (pull?.remote === push.remote && pull.ref === push.ref && upstream)
    return ahead ? { kind: "push", label: `Push ↑${ahead}`, tip: `Push to ${name}` } : null;

  if (push.tracking) {
    const counts = await git(["rev-list", "--left-right", "--count", state.oid + "..." + push.tracking]);
    if (counts.code === 0) {
      const [outgoing, incoming] = counts.stdout.trim().split(/\s+/).map(Number);
      if (incoming) return { label: `↑${outgoing} ↓${incoming}`, tip: `Push target ${name} has commits missing locally.` };
      if (!outgoing) return null;
      return { kind: "push", label: `Push ↑${outgoing}`, tip: `Push to ${name}` };
    }
  }
  return { kind: "push", label: "Push", tip: `Push to ${name}` };
}

export function remoteArgs(kind, expected, current, remote) {
  if (!current || current.ref !== expected.ref || current.oid !== expected.oid)
    throw Error("The current branch or commit changed. Refresh and try again.");
  if (kind === "publish") {
    if (current.hasUpstream || !current.remotes.includes(remote))
      throw Error("The upstream or remote changed. Refresh and try again.");
    return pushArgs(remote, current.ref, current.ref, true);
  }
  const key = kind === "pull" ? "upstream" : "push";
  const target = current[key];
  if (!target || target.remote !== expected[key]?.remote || target.ref !== expected[key]?.ref)
    throw Error("The remote branch changed. Refresh and try again.");
  if (kind === "pull")
    return ["pull", "--ff-only", "--no-rebase", "--no-autostash", "--", target.remote, target.ref];
  return pushArgs(target.remote, current.oid, target.ref);
}

function pushArgs(remote, from, to, publish = false) {
  return ["-c", "push.followTags=false", "-c", `remote.${remote}.mirror=false`,
    "push", ...(publish ? ["--set-upstream"] : []), "--", remote, `${from}:${to}`];
}
