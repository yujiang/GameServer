# ts格式规范

1. 关于if
if (xxx 较短) return xx;  ok!
if (xxx... 非常长) return xx;  改为 =>
if (xxx... 非常长) {
    return xx;
}

if (xxx) xx(较短);  ok!
if (xxx) xxx(非常长);  改为 =>
if (xxx) {
    xxx(非常长);
}

if () { return xx };  改为 =>
if () {
    return xx;
}

2. 关于return
return后多一行空行

if () return xx;  
                //空白行
let a = 0

if () {
    return xx;
}
                //空白行                
let a = 0

3. 合适的空行 - 便于阅读
4. 合理的注释 - 复杂的逻辑，长的判断
