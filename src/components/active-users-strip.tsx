"use client";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  nameInitials,
  splitActiveAvatars,
  type RecentActiveUser,
} from "@/lib/recent-activity";

const AVATAR_SIZE = "size-7";
const AVATAR_RING =
  "ring-2 ring-background";

function UserAvatar({
  user,
  className,
}: {
  user: RecentActiveUser;
  className?: string;
}) {
  return (
    <Avatar className={cn(AVATAR_SIZE, AVATAR_RING, className)}>
      <AvatarImage
        src={user.image ?? undefined}
        alt=""
        referrerPolicy="no-referrer"
      />
      <AvatarFallback className="bg-primary-100 text-[10px] font-semibold tracking-tight text-primary-700">
        {nameInitials(user.name)}
      </AvatarFallback>
    </Avatar>
  );
}

function OverflowList({ users }: { users: RecentActiveUser[] }) {
  return (
    <ul className="max-h-64 space-y-1 overflow-y-auto">
      {users.map((user) => (
        <li key={user.id} className="flex items-center gap-2 rounded-md px-1 py-1">
          <UserAvatar user={user} className="ring-0" />
          <span className="min-w-0 truncate text-sm text-foreground">
            {user.name}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ActiveUsersStrip({ users }: { users: RecentActiveUser[] }) {
  if (users.length === 0) return null;

  const { visible, overflow } = splitActiveAvatars(users);

  return (
    <div
      className="ml-auto flex min-w-0 items-center gap-2"
      aria-label="Active since yesterday"
    >
      <p className="text-xs text-muted-foreground whitespace-nowrap">
        Active since yesterday
      </p>
      <div className="flex items-center">
        {visible.map((user, index) => (
          <Tooltip key={user.id}>
            <TooltipTrigger asChild>
              <button
                type="button"
                className={cn(
                  "relative inline-flex rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  index > 0 && "-ml-1.5"
                )}
                style={{ zIndex: index + 1 }}
              >
                <UserAvatar user={user} />
                <span className="sr-only">{user.name}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent>{user.name}</TooltipContent>
          </Tooltip>
        ))}
        {overflow.length > 0 && (
          <Popover>
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(
                  "relative -ml-1.5 inline-flex size-7 items-center justify-center rounded-full",
                  AVATAR_RING,
                  "bg-muted text-[10px] font-semibold text-muted-foreground",
                  "transition-colors hover:bg-muted/80 hover:text-foreground",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                )}
                style={{ zIndex: visible.length + 1 }}
                aria-label={`${overflow.length} more active ${overflow.length === 1 ? "person" : "people"}`}
              >
                +{overflow.length}
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-56 p-2">
              <p className="px-1 pb-1.5 text-xs font-medium text-muted-foreground">
                Also active
              </p>
              <OverflowList users={overflow} />
            </PopoverContent>
          </Popover>
        )}
      </div>
    </div>
  );
}
