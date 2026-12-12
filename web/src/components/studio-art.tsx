import type { LucideIcon } from "lucide-react";

function CatFace() {
    return (
        <g stroke="#262337" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round">
            <path fill="#38374e" d="M18 83Q11 48 21 22Q25 13 36 19L73 43Q101 37 129 42L170 18Q182 11 184 28L183 81C207 128 164 155 103 157C36 159 -4 132 18 83Z" />
            <path fill="#29293f" stroke="none" d="M15 97C17 147 165 159 183 85C200 132 158 155 102 155Q9 155 15 97Z" />
            <path fill="#f79b95" stroke="none" d="M28 69Q24 51 30 32Q45 40 54 53Q42 57 28 69ZM157 49L175 33L174 67Z" />
            <path fill="none" stroke="#68627c" strokeWidth="3" d="M20 90Q22 81 30 75M43 63L49 60" />
            <g fill="#fff6d6" strokeWidth="3">
                <ellipse cx="66" cy="99" rx="20" ry="24" />
                <ellipse cx="124" cy="98" rx="20" ry="24" />
            </g>
            <g fill="#252437" stroke="none">
                <ellipse cx="60" cy="99" rx="11" ry="17" />
                <ellipse cx="118" cy="98" rx="11" ry="17" />
                <circle cx="56" cy="92" r="4.3" fill="#fff" />
                <circle cx="114" cy="91" r="4.3" fill="#fff" />
                <ellipse cx="37" cy="120" rx="10" ry="5" fill="#e88780" />
                <ellipse cx="155" cy="118" rx="10" ry="5" fill="#e88780" />
            </g>
            <path fill="#ffb18e" stroke="none" d="M88 112Q95 109 102 112Q100 117 95 118Q90 117 88 112Z" />
            <path fill="none" stroke="#fff3d6" strokeWidth="3" d="M84 123Q90 128 95 120Q100 128 106 123M27 111L4 106M27 121L6 125M168 108L196 101M169 119L195 122" />
            <g transform="rotate(9 112 39)">
                <path fill="#ee6045" d="M99 21Q92 5 109 4L111 22Z" />
                <path fill="#fa7350" d="M66 56C38 51 35 32 68 21C89 14 146 10 162 31Q171 44 149 54L146 62Q111 56 68 64Z" />
                <path fill="#cc4736" d="M65 54Q110 43 151 53L148 63Q105 58 68 65Z" />
                <path d="M61 36Q68 29 83 28" fill="none" stroke="#ffbe82" strokeWidth="5" />
                <path d="M116 34C109 24 99 24 99 34S109 44 116 34S133 24 133 34S123 44 116 34Z" fill="none" stroke="#fff5ca" strokeWidth="4" />
            </g>
        </g>
    );
}

export function StudioMark({ className }: { className: string }) {
    return (
        <svg viewBox="-5 -5 210 172" aria-hidden="true" className={className}>
            <path className="hidden dark:block" fill="#ffe9c9" stroke="#ffe9c9" strokeWidth="10" strokeLinejoin="round" d="M18 83Q11 48 21 22Q25 13 36 19L54 29Q86 3 120 11Q148 13 157 26L170 18Q182 11 184 28L183 81C207 128 164 155 103 157C36 159 -4 132 18 83Z" />
            <CatFace />
        </svg>
    );
}

export function PageSketch({ icon: Icon, className = "w-40" }: { icon: LucideIcon; className?: string }) {
    return (
        <svg viewBox="0 -15 220 165" aria-hidden="true" className={className}>
            <ellipse cx="108" cy="138" rx="75" ry="7" fill="currentColor" opacity=".1" />
            <g transform="translate(43 -10) rotate(-7 62 55) scale(.65)">
                <CatFace />
            </g>
            <g stroke="#28263b" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round">
                <path fill="#f9aa69" d="M36 78L103 73L117 81L181 78L172 137H49Z" />
                <path fill="#8edbd1" d="M39 97L57 73L167 88L165 135L48 138Z" />
                <path fill="#fff5d7" d="M40 90L110 93L123 85L186 88L175 137L49 139Z" />
                <path fill="#42415a" d="M61 97C54 72 93 70 90 97Q76 107 61 97ZM128 93C125 69 160 70 157 94Q142 105 128 93Z" />
                <path fill="none" stroke="#9892ad" strokeWidth="2.5" d="M70 96L70 92M79 97L79 93M138 93L138 89M147 93L147 89" />
            </g>
            <Icon x="94" y="101" width="31" height="31" color="#bd4b28" strokeWidth={2.2} />
            <path fill="#ffbc47" d="M26 44Q28 58 41 60Q28 61 26 77Q23 62 10 60Q23 57 26 44ZM190 18Q191 34 206 36Q192 39 190 55Q188 39 173 36Q186 34 190 18Z" />
        </svg>
    );
}

export function StudioFlight() {
    return (
        <svg aria-hidden="true" viewBox="0 0 660 365" className="pointer-events-none absolute top-0 left-1/2 h-[46%] max-w-full -translate-x-1/2 select-none @min-[640px]:top-1/2 @min-[640px]:right-0 @min-[640px]:left-auto @min-[640px]:h-auto @min-[640px]:w-[53%] @min-[640px]:translate-x-0 @min-[640px]:-translate-y-1/2">
            <g className="fill-[#fff6c7] dark:fill-[#ffeba9]">
                <circle className="dark:hidden" cx="511" cy="104" r="67" />
                <path className="hidden dark:block" d="M544 39A70 70 0 1 0 579 141A62 62 0 0 1 544 39Z" />
            </g>
            <g className="fill-[#fffdf2] dark:fill-[#696c9a]">
                <path d="M13 174C13 164 44 166 55 164C51 136 87 132 95 147C108 115 166 113 174 147C195 141 221 149 227 163Q268 163 273 174Z" />
                <path d="M438 197Q441 183 479 182C489 155 519 160 531 170C535 130 611 114 620 160C638 159 647 173 646 180Q658 182 658 197Z" />
            </g>
            <g fill="none" stroke="#fff6d9" strokeWidth="3.5" strokeLinecap="round">
                <path d="M26 182H100M484 206H547M555 206H569M630 91H650M557 103H614M601 115H625" opacity=".8" />
                <path className="stroke-[#579e9e] dark:stroke-[#fff6d9]" d="M90 294C12 322 100 353 173 316S316 264 349 302C393 351 258 353 274 309C293 263 454 360 558 291Q606 260 654 268" strokeDasharray="6 10" />
            </g>
            <path fill="#ffc24d" d="M109 45Q112 73 137 77Q113 81 109 110Q105 82 81 77Q106 74 109 45ZM556 262Q559 280 577 283Q559 287 556 306Q553 286 535 283Q554 279 556 262Z" />
            <path fill="#fff8d6" d="M52 205Q54 219 68 220Q54 223 52 239Q50 223 36 220Q49 218 52 205ZM381 14Q383 29 397 31Q383 33 381 50Q379 34 364 31Q379 29 381 14ZM612 38L616 49L627 53L616 57L612 69L608 57L597 53L608 49Z" />
            <g stroke="#262337" strokeWidth="4.5" strokeLinejoin="round" strokeLinecap="round">
                <path fill="#39384f" d="M390 204C486 182 415 98 499 100C553 101 545 168 513 165C492 163 512 125 491 134C470 144 485 232 401 235Z" />
                <path fill="none" stroke="#65617d" strokeWidth="6" d="M463 148Q468 115 493 115" />
                <path fill="#39384f" d="M249 219Q272 161 321 154C378 145 434 160 434 217L398 244L256 266Z" />
                <path fill="#81d3c4" d="M309 189C349 106 401 175 439 92L435 122L465 122C407 182 374 136 331 197Z" />
                <path fill="#4cb9ae" d="M323 183Q384 128 437 177L407 177L415 194C381 169 347 190 327 209Z" />
                <path fill="#63cbbb" d="M232 182Q288 202 331 153L348 180Q326 215 265 223Z" />
                <g transform="translate(81 295) rotate(-12)">
                    <path fill="#ffdaa1" d="M0 0L75 -26L450 -26V26H75Z" />
                    <path fill="#2c2a3d" d="M0 0L28 -10Q35 0 28 10Z" />
                    <path fill="#ffbe43" d="M75 -26H428V26H75Q58 17 73 9Q54 0 73 -9Q60 -19 75 -26Z" />
                    <path fill="#ee843c" stroke="none" d="M75 10H410V24H76Q63 18 75 10Z" />
                    <path fill="#ffe780" stroke="none" d="M76 -24H410V-10H75Q65 -17 76 -24Z" />
                    <path fill="none" strokeWidth="2.5" d="M73 9H408M73 -9H409" opacity=".55" />
                    <path fill="#fa927e" d="M432 -26H475Q493 -26 493 -7V7Q493 26 475 26H432Z" />
                    <path fill="none" stroke="#ffcfaa" strokeWidth="6" d="M457 -13H477" />
                    <path fill="#bae5d7" d="M405 -27H445V27H405Z" />
                    <path fill="none" strokeWidth="3" d="M415 -20V20M435 -20V20" />
                </g>
                <path fill="#3e3c55" d="M373 209C350 238 363 272 394 261C415 253 395 223 410 205" />
                <path fill="#3d3c54" d="M226 205C202 221 200 252 221 257C248 263 243 226 260 218M296 200C276 228 286 253 309 244Q324 238 326 212" />
                <path fill="none" stroke="#9793b2" strokeWidth="3.5" d="M219 249L220 243M229 249L230 243M300 237L300 231M310 236L310 230M380 254L380 248M390 253L389 247" />
            </g>
            <g transform="translate(144 29) rotate(-8 117 100) scale(1.18)">
                <CatFace />
            </g>
            <g stroke="#fff8d7" fill="none" strokeWidth="4.4" strokeLinecap="round">
                <path d="M594 180L646 169M584 213L617 206M631 203L640 201M171 308L218 298" />
                <path className="stroke-[#579e9e] dark:stroke-[#fff6d9]" strokeWidth="5.5" d="M83 278L77 266M68 288L54 285M69 304L57 311" />
            </g>
        </svg>
    );
}
