export function revealSections(selector) {
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  if (motion.matches || !('IntersectionObserver' in window)) return;
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.remove('scroll-wait');
      entry.target.classList.add('scroll-enter');
      observer.unobserve(entry.target);
    }
  }, { threshold: 0.12 });
  for (const section of document.querySelectorAll(selector)) {
    if (section.getBoundingClientRect().top < innerHeight) continue;
    section.classList.add('scroll-wait');
    observer.observe(section);
  }
  motion.addEventListener('change', event => {
    if (!event.matches) return;
    observer.disconnect();
    document.querySelectorAll('.scroll-wait').forEach(section => section.classList.remove('scroll-wait'));
  });
}
