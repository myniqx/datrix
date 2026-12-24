import type { ReactNode } from "react";
import { siGithub } from "simple-icons";
import { Link } from "react-router";
import { DatrixLogo } from "./logo";
import { DATRIX_GITHUB_URL, DATRIX_VERSION } from "@/data/constants";

export function DocsNavbar({ menu }: { menu?: ReactNode }) {
	return (
		<header className="fixed top-0 left-0 right-0 z-50 border-b border-border/40 bg-background/80 backdrop-blur-sm">
			<div className="flex justify-center px-6">
				<div className="flex h-14 w-full max-w-300 items-center justify-between">
					{/* Left — datrix → landing, docs → /docs, version badge */}
					<div className="flex items-center gap-2.5">
						{menu}
						<Link
							to="/"
							className="flex items-center gap-2.5 text-foreground/80 hover:text-foreground transition-colors"
						>
							<div className="text-primary">
								<DatrixLogo size={22} />
							</div>
							<span className="text-sm font-semibold">datrix</span>
						</Link>
						<span className="text-foreground/30">/</span>
						<Link
							to="/docs/"
							className="text-sm text-foreground/60 hover:text-foreground transition-colors"
						>
							docs
						</Link>
						<span className="text-xs font-medium px-1.5 py-0.5 rounded-full border text-badge-foreground border-badge-border bg-badge-background">
							{DATRIX_VERSION}
						</span>
					</div>

					{/* Right — github */}
					<div className="flex items-center gap-2">
						<a
							href={DATRIX_GITHUB_URL}
							target="_blank"
							rel="noopener noreferrer"
							className="flex items-center gap-1.5 text-sm text-foreground/60 hover:text-foreground transition-colors px-2 py-1"
						>
							<svg role="img" viewBox="0 0 24 24" className="size-4 fill-current">
								<path d={siGithub.path} />
							</svg>
							GitHub
						</a>
					</div>
				</div>
			</div>
		</header>
	);
}
