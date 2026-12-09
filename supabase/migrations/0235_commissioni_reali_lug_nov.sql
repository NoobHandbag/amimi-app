-- 0235_commissioni_reali_lug_nov.sql (2026-12-09; OK esplicito di Dan in chat il 09-12: "Yes, both", applicare la 0235 e poi chiudere lug-set)
-- Numero 0235: la 0234 e' presa da amimi-app#247 (cs_reopen_skip_closure, non ancora applicata). Se #247 cambia numero, questa resta 0235.
--
-- Audit 2026-12, azione B22 (decisione 7 del piano): da luglio shopify-sync scrive payment_fees come stima
-- -(lordo x 2,2% + 0,25) (shopify-sync/index.ts:374) e il resync non la riscrive mai (righe 247 e 479 aggiornano altri
-- campi). La riga Commissioni del CE e' sum(payment_fees), quindi lug-nov e' stimata al 100%.
-- Misura del 09-12 contro gli export mensili ai commercialisti (Shopify Payments: colonna commissione per transazione;
-- PayPal: tariffa delle vendite Express Checkout), abbinati PER NUMERO D'ORDINE: 792 ordini su 794 abbinati.
--   mese  app (stima)  reale    scarto
--   lug   452,10       557,27   105,17
--   ago   206,99       243,44    36,45
--   set   383,11       464,20    81,09
--   ott   453,37       556,97   103,60
--   nov   675,84       863,35   187,51
-- I due ordini senza transazione negli export (#1699 di agosto, pagato senza carta ne' PayPal, e #1781 di settembre,
-- ordine di test rimborsato) hanno commissione reale 0. I rimborsi non restituiscono commissioni (0 negli export).
--
-- Cosa fa: riscrive payment_fees degli ordini lug-nov 2026 col valore reale dell'ordine (non pro quota), con
-- before/after per ordine in change_log. Scrittura core fuori dalla write-api: eccezione alla Regola Ferrea 13
-- autorizzata dalla decisione 7 del piano e dall'OK di Dan in chat del 09-12 ("Yes, both").
-- Dati: solo numero d'ordine e importo della commissione (repo pubblico: nessun nome, email o id di transazione).
-- Guardie: (1) ogni ordine da toccare ha ancora la stima esatta (nessuno l'ha cambiato nel frattempo); (2) totale per
-- mese = reale atteso; (3) impronta: CE dei mesi diversi da lug-nov identico al centesimo, giacenze identiche, nei mesi
-- lug-nov cambiano solo le chiavi attese; (4) ce_snapshots non toccati (gen-giu chiusi, nessun ordine di quei mesi).
-- Rollback: update dai before di change_log con chi = 'commissioni-reali-lug-nov-2026-12-09'.

create temp table _fee0235 on commit drop as
select split_part(t, ':', 1) as order_number, split_part(t, ':', 2)::numeric as fee_reale
  from string_to_table(
    '1434:2.53;1435:1.69;1436:4.43;1437:5.11;1438:1.86;1439:2.30;1440:2.53;1441:6.34;1442:3.13;1443:1.45;' ||
    '1444:1.69;1445:2.30;1446:4.43;1447:3.31;1448:7.84;1449:2.30;1450:1.65;1451:4.02;1452:2.30;1453:2.03;1454:1.84;' ||
    '1455:1.18;1456:3.54;1457:1.69;1458:1.69;1459:1.27;1460:3.24;1461:3.71;1462:1.57;1463:2.53;1464:1.27;1465:1.18;' ||
    '1466:2.18;1467:3.48;1468:4.43;1469:1.52;1470:1.86;1471:2.53;1472:2.30;1473:4.05;1474:2.30;1475:3.54;1476:1.69;' ||
    '1477:4.02;1478:4.02;1479:3.07;1480:4.43;1481:5.71;1482:3.54;1483:2.30;1484:1.18;1485:2.18;1486:4.02;1487:1.96;' ||
    '1488:7.15;1489:2.03;1490:2.30;1491:4.94;1492:2.53;1493:1.65;1494:2.30;1495:2.74;1496:3.48;1497:2.53;1498:1.69;' ||
    '1499:4.35;1500:2.53;1501:4.02;1502:4.43;1503:2.30;1504:4.57;1505:1.69;1506:4.59;1507:7.69;1508:2.18;1509:2.30;' ||
    '1510:2.15;1511:2.30;1512:6.13;1513:4.43;1514:5.71;1515:1.01;1516:2.06;1517:4.34;1518:4.35;1519:1.01;1520:3.84;' ||
    '1521:4.14;1522:2.27;1523:3.41;1524:1.01;1525:2.03;1526:1.01;1527:2.85;1528:1.86;1529:2.03;1530:1.69;1531:4.02;' ||
    '1532:2.49;1533:1.08;1534:3.75;1535:2.99;1536:1.49;1537:2.03;1538:2.39;1539:3.54;1540:4.02;1541:1.01;1542:1.98;' ||
    '1543:1.39;1544:4.02;1545:6.17;1546:10.55;1547:5.45;1548:2.82;1549:5.45;1550:3.10;1551:2.82;1552:4.53;1553:3.10;' ||
    '1554:7.09;1555:2.82;1556:1.08;1557:2.82;1558:5.65;1559:7.09;1560:3.10;1561:4.02;1562:3.10;1563:2.53;1564:4.02;' ||
    '1565:2.93;1566:3.10;1567:4.94;1568:2.30;1569:7.84;1570:1.39;1571:4.94;1572:2.20;1573:1.13;1574:1.08;1575:2.30;' ||
    '1576:4.77;1577:2.03;1578:4.57;1579:5.74;1580:1.69;1581:2.49;1582:2.30;1583:2.25;1584:1.71;1585:4.43;1586:1.08;' ||
    '1587:9.28;1588:2.15;1589:1.69;1590:1.86;1591:4.02;1592:1.84;1593:2.69;1594:2.30;1595:3.10;1596:4.02;1597:2.53;' ||
    '1598:5.63;1599:6.13;1600:1.84;1601:2.53;1602:4.43;1603:4.02;1604:4.02;1605:2.53;1606:4.02;1607:4.02;1608:4.02;' ||
    '1609:4.43;1610:2.30;1611:1.69;1612:1.84;1613:2.82;1614:3.24;1615:2.53;1616:1.71;1617:1.08;1618:2.30;1619:0.93;' ||
    '1620:9.00;1621:4.02;1622:1.01;1623:0.75;1624:1.71;1625:1.71;1626:2.53;1627:3.16;1628:4.05;1629:1.57;1630:1.08;' ||
    '1631:1.39;1632:1.84;1633:2.30;1634:2.39;1635:1.71;1636:1.08;1637:1.71;1638:2.53;1639:2.03;1640:1.71;1641:1.84;' ||
    '1642:2.53;1643:7.84;1644:4.02;1645:2.03;1646:2.03;1647:1.86;1648:1.86;1649:4.43;1650:1.84;1651:1.86;1652:3.54;' ||
    '1653:2.03;1654:2.03;1655:2.03;1656:0.93;1657:1.84;1658:2.53;1659:3.54;1660:2.15;1661:3.24;1662:2.30;1663:3.75;' ||
    '1664:2.03;1665:2.53;1666:4.53;1667:1.69;1668:9.08;1669:4.02;1670:1.86;1671:3.16;1672:4.77;1673:2.53;1674:1.01;' ||
    '1675:3.20;1676:1.84;1677:4.43;1678:1.58;1679:4.43;1680:3.10;1681:2.30;1682:2.31;1683:1.62;1684:2.30;1685:1.01;' ||
    '1686:2.30;1687:5.71;1688:2.03;1689:6.34;1690:1.86;1691:5.74;1692:1.01;1693:1.62;1694:1.58;1695:1.84;1696:3.24;' ||
    '1697:2.30;1698:6.34;1699:0.00;1700:2.30;1701:5.74;1702:3.75;1703:6.06;1704:3.48;1705:5.55;1706:1.01;1707:2.30;' ||
    '1708:4.02;1709:7.98;1710:3.24;1711:5.55;1712:4.02;1713:3.10;1714:3.54;1715:5.55;1716:2.53;1717:2.03;1718:2.53;' ||
    '1719:1.86;1720:1.01;1721:3.10;1722:1.86;1723:2.30;1724:2.30;1725:9.33;1726:0.57;1727:2.53;1728:2.53;1729:3.16;' ||
    '1730:7.98;1731:2.30;1732:2.30;1733:2.53;1734:3.92;1735:0.93;1736:3.10;1737:2.53;1738:3.16;1739:3.24;1740:3.16;' ||
    '1741:4.14;1742:7.98;1743:1.86;1744:2.53;1745:1.31;1746:1.96;1747:2.53;1748:2.53;1749:2.82;1750:1.08;1751:3.48;' ||
    '1752:3.16;1753:5.74;1754:2.30;1755:2.30;1756:2.30;1757:1.01;1758:7.98;1759:2.53;1760:1.30;1761:2.30;1762:2.30;' ||
    '1763:2.82;1764:2.03;1765:1.96;1766:3.48;1767:2.82;1768:2.53;1769:6.30;1770:2.93;1771:3.17;1772:2.30;1773:3.24;' ||
    '1774:3.16;1775:2.82;1776:2.53;1777:2.53;1778:4.43;1779:1.01;1780:3.24;1781:0.00;1782:14.82;1783:2.83;1784:2.30;' ||
    '1785:2.53;1786:4.43;1787:1.01;1788:2.30;1789:5.71;1790:5.76;1791:2.53;1792:4.43;1793:3.10;1794:7.98;1795:3.24;' ||
    '1796:3.10;1797:4.43;1798:2.30;1799:4.02;1800:6.13;1801:4.02;1802:7.09;1803:4.94;1804:4.94;1805:6.34;1806:5.21;' ||
    '1807:5.55;1808:3.16;1809:6.37;1810:5.45;1811:5.45;1812:2.53;1813:5.55;1814:2.53;1815:5.45;1816:3.24;1817:5.55;' ||
    '1818:5.74;1819:7.09;1820:2.82;1821:2.82;1822:3.16;1823:2.82;1824:4.43;1825:2.30;1826:5.45;1827:2.53;1828:2.30;' ||
    '1829:2.53;1830:4.94;1831:8.51;1832:4.02;1833:5.45;1834:2.30;1835:4.02;1836:4.02;1837:5.45;1838:2.82;1839:1.57;' ||
    '1840:4.02;1841:4.94;1842:2.53;1843:4.87;1844:4.02;1845:2.82;1846:3.10;1847:2.30;1848:6.13;1849:5.55;1850:2.53;' ||
    '1851:5.71;1852:4.02;1853:3.10;1854:2.82;1855:1.62;1856:4.02;1857:3.10;1858:2.30;1859:4.94;1860:4.14;1861:4.87;' ||
    '1862:4.14;1863:2.82;1864:5.55;1865:2.30;1866:3.10;1867:4.02;1868:14.72;1869:2.82;1870:2.53;1871:5.55;1872:4.43;' ||
    '1873:2.82;1874:7.09;1875:5.65;1876:3.10;1877:1.20;1878:7.09;1879:4.43;1880:2.82;1881:1.58;1882:4.94;1883:2.82;' ||
    '1884:3.16;1885:2.53;1886:4.94;1887:3.10;1888:4.43;1889:2.30;1890:2.53;1891:5.45;1892:4.94;1893:2.82;1894:3.10;' ||
    '1895:7.98;1896:2.82;1897:4.48;1898:2.30;1899:2.56;1900:3.10;1901:4.43;1902:2.30;1903:4.02;1904:3.10;1905:2.56;' ||
    '1906:2.82;1907:2.56;1908:3.25;1909:4.43;1910:2.30;1911:3.33;1912:5.74;1913:2.82;1914:2.82;1915:2.56;1916:5.45;' ||
    '1917:6.34;1918:2.30;1919:2.56;1920:4.48;1921:3.10;1922:2.53;1923:2.56;1924:5.74;1925:4.02;1926:3.16;1927:2.56;' ||
    '1928:4.02;1929:4.02;1930:4.43;1931:2.82;1932:2.30;1933:4.02;1934:1.33;1935:1.33;1936:3.06;1937:2.32;1938:1.33;' ||
    '1939:4.02;1940:4.94;1941:2.30;1942:5.71;1943:0.54;1944:2.30;1945:4.43;1946:2.01;1947:2.82;1948:3.24;1949:4.02;' ||
    '1950:4.57;1951:8.34;1952:4.48;1953:3.10;1954:1.87;1955:3.10;1956:2.30;1957:4.57;1958:2.82;1959:4.02;1960:6.17;' ||
    '1961:2.53;1962:6.19;1963:5.40;1964:4.48;1965:4.94;1966:7.51;1967:2.56;1968:3.39;1969:2.82;1970:6.47;1971:6.81;' ||
    '1972:2.56;1973:2.82;1974:2.56;1975:6.41;1976:8.09;1977:4.48;1978:2.56;1979:2.82;1980:2.56;1981:4.48;1982:3.07;' ||
    '1983:7.76;1984:6.41;1985:4.94;1986:3.39;1987:4.48;1988:6.47;1989:8.21;1990:2.82;1991:4.48;1992:2.56;1993:2.56;' ||
    '1994:3.24;1995:2.82;1996:5.40;1997:5.86;1998:5.86;1999:8.43;2000:5.86;2001:2.03;2002:2.82;2003:2.82;2004:4.48;' ||
    '2005:3.39;2006:3.58;2007:2.56;2008:4.94;2009:4.48;2010:7.76;2011:5.86;2012:4.62;2013:2.56;2014:5.96;2015:4.48;' ||
    '2016:2.56;2017:5.96;2018:1.18;2019:5.86;2020:5.11;2021:2.15;2022:5.60;2023:4.94;2024:2.99;2025:2.05;2026:1.27;' ||
    '2027:5.86;2028:2.43;2029:2.82;2030:5.96;2031:0.61;2032:5.92;2033:1.09;2034:2.01;2035:0.58;2036:0.80;2037:2.82;' ||
    '2038:0.61;2039:1.01;2040:9.99;2041:4.48;2042:0.58;2043:0.58;2044:0.99;2045:0.80;2046:3.39;2047:0.60;2048:1.42;' ||
    '2049:2.82;2050:2.56;2051:5.40;2052:3.24;2053:2.82;2054:0.61;2055:4.48;2056:0.99;2057:3.10;2058:4.48;2059:3.54;' ||
    '2060:3.50;2061:3.61;2062:0.84;2063:1.18;2064:0.68;2065:3.24;2066:2.82;2067:9.89;2068:0.84;2069:3.88;2070:3.54;' ||
    '2071:4.25;2072:2.82;2073:2.43;2074:9.33;2075:6.08;2076:1.50;2077:6.08;2078:5.55;2079:2.82;2080:1.48;2081:3.67;' ||
    '2082:1.12;2083:6.47;2084:4.79;2085:1.33;2086:2.43;2087:3.41;2088:0.89;2089:5.55;2090:2.82;2091:2.03;2092:3.85;' ||
    '2093:2.43;2094:5.55;2095:5.45;2096:2.56;2097:2.56;2098:0.58;2099:2.53;2100:4.09;2101:0.58;2102:2.01;2103:4.94;' ||
    '2104:0.99;2105:3.07;2106:2.56;2107:1.50;2108:1.27;2109:0.85;2110:2.15;2111:4.22;2112:4.25;2113:4.62;2114:1.29;' ||
    '2115:7.05;2116:3.75;2117:8.20;2118:4.25;2119:2.82;2120:3.39;2121:0.85;2122:5.29;2123:1.40;2124:5.86;2125:5.55;' ||
    '2126:2.15;2127:3.56;2128:2.43;2129:2.43;2130:4.38;2131:7.98;2132:4.25;2133:3.07;2134:2.43;2135:2.03;2136:1.79;' ||
    '2137:3.08;2138:5.41;2139:4.38;2140:1.35;2141:2.43;2142:3.16;2143:5.55;2144:5.55;2145:2.43;2146:5.41;2147:0.57;' ||
    '2148:5.61;2149:2.43;2150:2.36;2151:1.78;2152:2.74;2153:3.08;2154:5.55;2155:3.16;2156:4.25;2157:4.25;2158:1.13;' ||
    '2159:5.55;2160:5.55;2161:9.45;2162:4.97;2163:2.43;2164:2.53;2165:3.16;2166:2.43;2167:3.97;2168:3.00;2169:3.08;' ||
    '2170:4.25;2171:0.57;2172:2.43;2173:2.43;2174:2.43;2175:0.92;2176:5.03;2177:2.21;2178:0.87;2179:2.43;2180:1.93;' ||
    '2181:0.69;2182:2.21;2183:3.14;2184:1.26;2185:0.73;2186:2.87;2187:3.86;2188:1.13;2189:1.94;2190:3.78;2191:0.48;' ||
    '2192:3.01;2193:2.43;2194:5.96;2195:1.41;2196:0.92;2197:2.43;2198:3.16;2199:2.03;2200:8.58;2201:1.21;2202:3.16;' ||
    '2203:2.43;2204:0.57;2205:0.57;2206:4.25;2207:5.55;2208:4.25;2209:2.43;2210:6.08;2211:6.08;2212:0.92;2213:0.73;' ||
    '2214:5.76;2215:2.95;2216:2.43;2217:3.08;2218:4.25;2219:6.08;2220:0.57;2221:8.15;2222:1.27;2223:2.79;2224:0.80;' ||
    '2225:4.48;2226:2.82;2227:3.29'
  , ';') t;

create temp table _ord0235 on commit drop as
select o.id, o.order_id, o.year, o.month, o.gross_total, o.payment_fees as prima, -f.fee_reale as dopo
  from shopify_orders o
  join _fee0235 f on f.order_number = o.order_number
 where o.year = 2026 and o.month between 7 and 11;

create temp table _ce0235 on commit drop as
select 'amimi'::text ce, year, month, to_jsonb(a) j from v_ce_amimi_summary a
union all
select 'totale', year, month, to_jsonb(t) from v_ce_totale t;

create temp table _inv0235 on commit drop as
select md5(coalesce(string_agg(t::text, '|' order by t.codice_norm), '')) h
  from (select codice_norm, giacenza_attuale from v_inventory) t;

create temp table _snap0235 on commit drop as
select md5(coalesce(string_agg(s::text, '|' order by s.ce, s.year, s.month), '')) h from ce_snapshots s;

do $$
declare v_n int; v_diff text;
begin
  select count(*) into v_n from shopify_orders where year = 2026 and month between 7 and 11;
  if v_n <> 794 or (select count(*) from _ord0235) <> 794 then
    raise exception '0235: attesi 794 ordini lug-nov tutti abbinati, trovati % ordini e % abbinati', v_n, (select count(*) from _ord0235);
  end if;
  select count(*) into v_n from _ord0235 where prima <> -round(gross_total * 0.022 + 0.25, 2);
  if v_n <> 0 then raise exception '0235: % ordini non hanno piu'' la stima 2,2%% + 0,25: qualcuno li ha cambiati', v_n; end if;
  select string_agg(month || '=' || s, ' ' order by month) into v_diff
    from (select month, -sum(dopo) s from _ord0235 group by month) x;
  if v_diff <> '7=557.27 8=243.44 9=464.20 10=556.97 11=863.35' then
    raise exception '0235: totali reali per mese diversi dalla misura del 09-12: %', v_diff;
  end if;
end $$;

insert into change_log (tbl, row_id, op, before, after, chi, source)
select 'shopify_orders', order_id, 'update',
       jsonb_build_object('payment_fees', prima, 'year', year, 'month', month),
       jsonb_build_object('payment_fees', dopo, 'fonte', 'export corrispettivi Shopify Payments + PayPal'),
       'commissioni-reali-lug-nov-2026-12-09', 'claude-code-migration'
  from _ord0235
 where prima <> dopo;

update shopify_orders o set payment_fees = t.dopo
  from _ord0235 t
 where o.id = t.id and o.payment_fees <> t.dopo;

do $$
declare v_diff text; v_fuori text;
begin
  -- mesi fuori da lug-nov: identici al centesimo
  select string_agg(p.ce || '-' || p.year || '-' || p.month || ' ' || k, ', ') into v_fuori
    from _ce0235 p
    join (select 'amimi'::text ce, year, month, to_jsonb(a) j from v_ce_amimi_summary a
          union all
          select 'totale', year, month, to_jsonb(t) from v_ce_totale t) l
      on l.ce = p.ce and l.year = p.year and l.month = p.month,
         jsonb_object_keys(p.j) k
   where not (p.year = 2026 and p.month between 7 and 11)
     and (l.j -> k) is distinct from (p.j -> k)
     and not (jsonb_typeof(p.j -> k) = 'number' and abs((l.j->>k)::numeric - (p.j->>k)::numeric) <= 0.005);
  if v_fuori is not null then raise exception '0235: si e'' mosso un mese fuori da lug-nov: %', v_fuori; end if;

  -- mesi lug-nov: solo le chiavi attese, coi delta attesi
  select string_agg(p.ce || '-' || p.month || ':' || k || ' ' || round((l.j->>k)::numeric - (p.j->>k)::numeric, 2), ', '
                    order by p.ce, p.month, k) into v_diff
    from _ce0235 p
    join (select 'amimi'::text ce, year, month, to_jsonb(a) j from v_ce_amimi_summary a
          union all
          select 'totale', year, month, to_jsonb(t) from v_ce_totale t) l
      on l.ce = p.ce and l.year = p.year and l.month = p.month,
         jsonb_object_keys(p.j) k
   where p.year = 2026 and p.month between 7 and 11
     and jsonb_typeof(p.j -> k) = 'number'
     and abs((l.j->>k)::numeric - (p.j->>k)::numeric) > 0.005;
  if v_diff is distinct from 'amimi-7:commissioni -105.17, amimi-7:mc1 -105.17, amimi-7:mc2 -105.17, amimi-8:commissioni -36.45, amimi-8:mc1 -36.45, amimi-8:mc2 -36.45, amimi-9:commissioni -81.09, amimi-9:mc1 -81.09, amimi-9:mc2 -81.09, amimi-10:commissioni -103.60, amimi-10:mc1 -103.60, amimi-10:mc2 -103.60, amimi-11:commissioni -187.51, amimi-11:mc1 -187.51, amimi-11:mc2 -187.51, totale-7:commissioni -105.17, totale-7:mc1 -105.17, totale-7:mc2 -105.17, totale-8:commissioni -36.45, totale-8:mc1 -36.45, totale-8:mc2 -36.45, totale-9:commissioni -81.09, totale-9:mc1 -81.09, totale-9:mc2 -81.09, totale-10:commissioni -103.60, totale-10:mc1 -103.60, totale-10:mc2 -103.60, totale-11:commissioni -187.51, totale-11:mc1 -187.51, totale-11:mc2 -187.51' then
    raise exception '0235: lug-nov non si muovono delle sole commissioni attese: %', coalesce(v_diff, '(nessuna differenza)');
  end if;

  if (select md5(coalesce(string_agg(t::text, '|' order by t.codice_norm), '')) from (select codice_norm, giacenza_attuale from v_inventory) t)
     <> (select h from _inv0235) then
    raise exception '0235: le giacenze si sono mosse';
  end if;
  if (select md5(coalesce(string_agg(s::text, '|' order by s.ce, s.year, s.month), '')) from ce_snapshots s) <> (select h from _snap0235) then
    raise exception '0235: ce_snapshots e'' cambiato';
  end if;
end $$;
