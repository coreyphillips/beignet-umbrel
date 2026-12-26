import { Children, isValidElement, useEffect, useRef, useState } from 'react';
import { m } from 'motion/react';
import { Help } from './ui.jsx';
import { springs } from '../lib/motion.js';

const slug = (title) => title.toLowerCase().replace(/[^a-z]+/g, '-');

/** One part of a long settings form, under its own heading. */
export function Section({ title, help, children }) {
	return (
		<section className="section" data-section={slug(title)} aria-label={title}>
			<h4>
				{title}
				{help && <Help>{help}</Help>}
			</h4>
			{children}
		</section>
	);
}

/**
 * A long form with its parts listed down the side. Everything is on one page,
 * so nothing typed in one part is out of sight of the button that saves it;
 * the list says where you are as you scroll and jumps to where you want to be.
 */
export default function Sections({ children }) {
	const body = useRef(null);
	const parts = Children.toArray(children).filter((c) => isValidElement(c) && c.type === Section);
	const titles = parts.map((c) => c.props.title);
	const [here, setHere] = useState(slug(titles[0] || ''));

	useEffect(() => {
		const scroller = body.current?.closest('.modal-body');
		if (!scroller) return undefined;
		const look = () => {
			const top = scroller.getBoundingClientRect().top;
			const all = [...body.current.querySelectorAll('[data-section]')];
			// At the end of the scroll the last part is the one being read, however
			// short it is.
			const ended = scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4;
			const passed = all.filter((el) => el.getBoundingClientRect().top - top < 90);
			const now = ended ? all[all.length - 1] : passed[passed.length - 1] || all[0];
			if (now) setHere(now.dataset.section);
		};
		scroller.addEventListener('scroll', look, { passive: true });
		return () => scroller.removeEventListener('scroll', look);
	}, []);

	const jump = (key) => {
		body.current?.querySelector(`[data-section="${key}"]`)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
	};

	return (
		<div className="sections">
			<nav className="sections-nav" aria-label="Sections">
				{titles.map((title) => {
					const key = slug(title);
					return (
						<button
							key={key}
							type="button"
							className={`nav-link${key === here ? ' active' : ''}`}
							aria-current={key === here ? 'true' : undefined}
							onClick={() => jump(key)}
						>
							{key === here && <m.span layoutId="section-here" className="nav-here" transition={springs.snap} />}
							<span>{title}</span>
						</button>
					);
				})}
			</nav>
			<div className="sections-body" ref={body}>
				{parts}
			</div>
		</div>
	);
}
