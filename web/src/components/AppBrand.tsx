import { useTranslation } from '@/lib/use-translation'

/** Use the same mark as the installed PWA, including when served from a subpath. */
export function AppBrand({ compact = false }: { compact?: boolean }) {
    const { t } = useTranslation()
    const size = compact ? 32 : 52
    return (
        <div className={compact ? 'flex items-center gap-2.5' : 'flex flex-col items-center gap-3'}>
            <img src={`${import.meta.env.BASE_URL}icon.svg`} width={size} height={size} alt="" />
            <span className={`font-semibold tracking-tight text-[var(--app-fg)] ${compact ? 'text-lg' : 'text-2xl'}`}>
                {t('login.title')}
            </span>
        </div>
    )
}
